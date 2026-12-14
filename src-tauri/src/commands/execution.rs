//! Per-request evidence. Count distinct Rayon workers that processed at
//! least one item, including nested maps. This is not peak concurrency.
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};

type Workers = Arc<OnceLock<Box<[AtomicBool]>>>;
thread_local! {
    static CURRENT: RefCell<Option<Workers>> = const { RefCell::new(None) };
}

// Only synchronous commands and the bodies of spawn_blocking/parallel jobs
// enter the scope. Never hold one across an await or move it between threads.
pub(super) struct Scope {
    workers: Workers,
    previous: Option<Workers>,
    _local: std::marker::PhantomData<Rc<()>>,
}

impl Scope {
    fn enter(workers: Workers) -> Self {
        let previous = CURRENT.with(|slot| slot.replace(Some(workers.clone())));
        Self {
            workers,
            previous,
            _local: std::marker::PhantomData,
        }
    }

    pub fn begin() -> Self {
        Self::enter(current())
    }

    pub fn count(&self) -> usize {
        self.workers.get().map_or(0, |flags| {
            flags.iter().filter(|v| v.load(Ordering::Relaxed)).count()
        })
    }
}

impl Drop for Scope {
    fn drop(&mut self) {
        CURRENT.with(|slot| slot.replace(self.previous.take()));
    }
}

fn current() -> Workers {
    CURRENT.with(|slot| slot.borrow().clone().unwrap_or_default())
}

fn mark(workers: &Workers) {
    let Some(i) = rayon::current_thread_index() else {
        return;
    };
    let flags = workers.get_or_init(|| {
        (0..rayon::current_num_threads())
            .map(|_| AtomicBool::new(false))
            .collect()
    });
    if let Some(flag) = flags.get(i) {
        if !flag.load(Ordering::Relaxed) {
            flag.store(true, Ordering::Relaxed);
        }
    }
}

/// Leaf jobs (individual rays or rows) only touch one atomic flag.
pub(super) fn leaf<T>() -> impl Fn(&T) + Sync + Send {
    let workers = current();
    move |_| mark(&workers)
}

/// Capture on the caller before dispatch. Restore the previous observer even
/// when a nested job fails or a worker steals work from a different request.
pub(super) fn task() -> impl Fn() -> Scope + Sync + Send {
    let workers = current();
    move || {
        mark(&workers);
        Scope::enter(workers.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rayon::prelude::*;

    #[test]
    fn counts_jobs_not_capacity_and_clears_between_requests() {
        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(3)
            .build()
            .unwrap();
        for expected in [1, 0] {
            let scope = Scope::begin();
            let enter = task();
            pool.install(|| {
                (0..expected).into_par_iter().for_each(|_| {
                    let _inside = enter();
                    let nested = Scope::begin();
                    (0..1).into_par_iter().inspect(leaf()).for_each(drop);
                    assert_eq!(nested.count(), 1);
                });
            });
            assert_eq!(scope.count(), expected);
        }
        let scope = Scope::begin();
        let enter = task();
        pool.broadcast(|_| {
            let _inside = enter();
        });
        assert_eq!(scope.count(), 3);
    }

    #[test]
    fn observers_do_not_cross_request_boundaries() {
        let outer = Scope::begin();
        std::thread::spawn(|| {
            let own = Scope::begin();
            (0..128).into_par_iter().inspect(leaf()).for_each(drop);
            assert!(own.count() > 0);
        })
        .join()
        .unwrap();
        assert_eq!(outer.count(), 0);
    }
}
