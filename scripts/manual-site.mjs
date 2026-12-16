import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { addMethodNotes } from "./manual-methods.mjs";
import katex from "katex";

const labels = {
  ja: {
    contents: "目次",
    open: "co-opt を開く",
    back: "前の機能",
    next: "次の機能",
    here: "このページの内容",
    filter: "機能名で絞り込む",
    empty: "一致する機能がありません。",
    skip: "本文へ",
    intro:
      "使いたい機能を選んでください。各ページで設定と操作、結果の読み方を確認できます。",
  },
  en: {
    contents: "Contents",
    open: "Open co-opt",
    back: "Previous topic",
    next: "Next topic",
    here: "On this page",
    filter: "Filter by topic",
    empty: "No matching topics.",
    skip: "Skip to content",
    intro:
      "Choose a feature to see its settings, follow the procedure and interpret the results.",
  },
};

function typeset(body) {
  return body.replace(
    /<span class="math (inline|display)">([\s\S]*?)<\/span>/g,
    (_, mode, source) => {
      const tex = source
        .slice(2, -2)
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&");
      return katex.renderToString(tex, {
        displayMode: mode === "display",
        output: "mathml",
        throwOnError: true,
        strict: "ignore",
        trust: false,
      });
    },
  );
}

// Pages builds link to the commit checked out by the workflow, including on forks.
function buildSource() {
  if (process.env.GITHUB_ACTIONS !== "true") return null;
  const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha } = process.env;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || "") || !/^[a-f0-9]{40}$/.test(sha || ""))
    throw new Error("Cannot identify the source revision of this GitHub Actions build.");
  const base = `https://github.com/${repo}`;
  return { base, sha, tree: `${base}/tree/${sha}` };
}

function sourceLinks(lang) {
  const source = buildSource();
  const ja = lang === "ja";
  if (!source) return ja
    ? "<p>ローカル版です。ビルドに使用したソース一式と変更履歴を確認してください。</p>"
    : "<p>Local build. Refer to the source files and history used for this build.</p>";
  const { base, tree, sha } = source;
  const file = `${base}/blob/${sha}`;
  const links = [
    [tree, (ja ? "ソースコード " : "Source code ") + sha.slice(0, 12)],
    [`${base}/archive/${sha}.zip`, ja ? "一式をダウンロード（ZIP）" : "Download source (ZIP)"],
    [`${base}/commits/${sha}/`, ja ? "この版までの変更履歴" : "History up to this build"],
    [`${file}/.github/workflows/pages.yml`, ja ? "公開手順" : "Pages workflow"],
    [`${file}/scripts/build-rust-wasm.sh`, ja ? "WebAssembly ビルドスクリプト" : "WebAssembly build script"],
    [`${file}/public/legal/third-party.txt`, ja ? "この版の第三者の権利表示" : "Third-party notices for this build"],
  ];
  return "<ul>" + links.map(([url, label]) => `<li><a href="${url}">${label}</a></li>`).join("") + "</ul>";
}

function manualPages(root) {
  const dir = resolve(root, "documentation/manual");
  const groups = JSON.parse(
    readFileSync(resolve(dir, "contents.json"), "utf8"),
  );
  const methods = JSON.parse(readFileSync(resolve(dir, 'methods.json'), 'utf8'));
  const publications = JSON.parse(readFileSync(resolve(dir, 'bibliography.json'), 'utf8'));
  const pages = new Map();
  const slugs = groups.flatMap((group) => group.topics);
  for (const lang of ["ja", "en"]) {
    const ui = labels[lang];
    const notice = readFileSync(resolve(dir, lang, "design-notice.html"), "utf8");
    const topics = new Map(
      slugs.map((slug) => {
        const body = readFileSync(resolve(dir, lang, slug + ".html"), "utf8");
        const match = body.match(/^<h1>([^<]+)<\/h1>/);
        if (!match) throw new Error("Missing title in " + lang + "/" + slug);
        return [
          slug,
          { title: match[1], body: typeset(body.slice(match[0].length)).replace("<!-- build-source -->", () => sourceLinks(lang)) },
        ];
      }),
    );
    addMethodNotes(topics, methods, publications, lang, buildSource());
    const link = (slug, active = "") =>
      `<a href="${slug}.html"${slug === active ? ' aria-current="page"' : ""}>${topics.get(slug).title}</a>`;
    const list = (items, active) =>
      "<ul>" +
      items.map((slug) => "<li>" + link(slug, active) + "</li>").join("") +
      "</ul>";
    for (const slug of ["index", ...slugs]) {
      const topic = topics.get(slug);
      const group = groups.find((g) => g.topics.includes(slug));
      const title = topic?.title ?? ui.contents;
      const other = lang === "en" ? "ja" : "en";
      const languages = ["ja", "en"]
        .map(
          (l) =>
            `<a lang="${l}" hreflang="${l}" href="../${l}/${slug}.html" ${l === lang ? 'aria-current="page"' : "data-language-link"}>${l === "ja" ? "日本語" : "English"}</a>`,
        )
        .join("");
      const side = groups
        .map(
          (g) =>
            `<details ${g === group ? "open" : ""}><summary>${g[lang]}</summary>${list(g.topics, slug)}</details>`,
        )
        .join("");
      const headings = topic
        ? Array.from(topic.body.matchAll(/<h2 id="([\w-]+)">([^<]+)<\/h2>/g))
        : [];
      const sections =
        headings.length > 1
          ? `<nav class="sections" aria-label="${ui.here}"><strong>${ui.here}</strong><ul>${headings.map((h) => `<li><a href="#${h[1]}">${h[2]}</a></li>`).join("")}</ul></nav>`
          : "";
      const index = slugs.indexOf(slug);
      const adjacent = [
        [slugs[index - 1], ui.back],
        [slugs[index + 1], ui.next],
      ]
        .filter(([key]) => key)
        .map(
          ([key, caption]) =>
            `<a href="${key}.html"><small>${caption}</small>${topics.get(key).title}</a>`,
        )
        .join("");
      const article = topic
        ? `<p class="crumb"><a href="index.html">${ui.contents}</a> / ${group[lang]}</p><h1>${title}</h1>${sections}${topic.body}<nav class="adjacent">${adjacent}</nav>`
        : `<h1>co-opt Manual</h1>${notice}<p class="intro">${ui.intro}</p><div class="search" hidden><label for="filter">${ui.filter}</label><input id="filter" type="search"></div><p id="no-match" hidden>${ui.empty}</p><div class="catalog">${groups.map((g) => `<section><h2>${g[lang]}</h2>${list(g.topics)}</section>`).join("")}</div>`;
      pages.set(
        `manual/${lang}/${slug}.html`,
        `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · co-opt Manual</title><link rel="alternate" hreflang="${other}" href="../${other}/${slug}.html">
<link rel="icon" type="image/svg+xml" href="../co-opt-logo.svg"><link rel="stylesheet" href="../manual.css"><script src="../manual.js" defer></script></head><body>
<a class="skip" href="#main">${ui.skip}</a><header><a class="brand" href="index.html"><img class="manual-logo" src="../co-opt-logo.svg" width="40" height="40" alt=""><span>co-opt <span class="manual-word">Manual</span></span></a><nav class="languages" aria-label="Language">${languages}</nav><a class="app" href="../../">${ui.open} ↗</a></header>
<div class="layout${topic ? "" : " home"}">${topic ? `<aside><nav aria-label="${ui.contents}"><a class="toc" href="index.html">${ui.contents}</a>${side}</nav></aside>` : ""}<main id="main">${article}</main></div></body></html>`,
      );
    }
  }
  pages.set(
    "manual/index.html",
    '<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>co-opt Manual</title><link rel="icon" type="image/svg+xml" href="co-opt-logo.svg"><link rel="stylesheet" href="manual.css"><script src="manual.js" defer></script><main><h1 class="manual-heading"><img class="manual-logo" src="co-opt-logo.svg" width="40" height="40" alt="">co-opt Manual</h1><nav class="languages"><a lang="ja" href="ja/index.html">日本語</a><a lang="en" href="en/index.html">English</a></nav></main></html>',
  );
  return pages;
}

export function manualSite() {
  let root;
  return {
    name: "co-opt-html-manual",
    config() {
      return { define: { "import.meta.env.VITE_COOPT_SOURCE_URL": JSON.stringify(buildSource()?.tree || "") } };
    },
    configResolved(config) {
      root = config.root;
    },
    configureServer(server) {
      let pages;
      const sources = resolve(root, "documentation/manual");
      server.watcher.add(sources);
      server.watcher.on("all", (_, file) => {
        if (resolve(file).startsWith(sources)) pages = undefined;
      });
      server.middlewares.use((request, response, next) => {
        const path = new URL(request.url, "http://localhost").pathname;
        const match = path.match(
          /\/(manual\/(?:ja\/|en\/)?(?:[a-z0-9-]+\.html)?)$/,
        );
        if (!match) return next();
        const key = match[1].endsWith("/") ? match[1] + "index.html" : match[1];
        pages ??= manualPages(root);
        if (!pages.has(key)) return next();
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.end(pages.get(key));
      });
    },
    generateBundle() {
      for (const [fileName, source] of manualPages(root))
        this.emitFile({ type: "asset", fileName, source });
    },
  };
}
