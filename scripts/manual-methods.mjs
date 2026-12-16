// Render the same bibliography and back-links in dev, Web and Desktop.
const sections = {
  numeric: ["最適化・公差解析", "Optimization and tolerancing"],
  optics: ["幾何光学・材料・回折格子", "Geometrical optics, materials and gratings"],
  fourier: ["結像・波面・干渉", "Imaging, wavefronts and interference"],
  surface: ["自由曲面・瞳積分・微分", "Freeforms, pupil integration and derivatives"],
  compare: ["他のソフトウェアとの比較", "Cross-tool comparisons"],
};
const escape = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const types = {
  theory: ["理論", "Theory"],
  related: ["関連資料", "Context"],
  comparison: ["比較資料", "Comparison"],
};

export function addMethodNotes(pages, methods, publications, lang, source) {
  const local = pair => pair[lang === "ja" ? 0 : 1];
  const refs = new Map(publications.map(ref => [ref.id, ref]));
  if (refs.size !== publications.length) throw Error("Duplicate reference ID");
  const uses = new Map();
  function file(path) {
    const code = "<code>" + escape(path) + "</code>";
    return source ? '<a href="' + source.base + '/blob/' + source.sha + '/' + path + '">' + code + '</a>' : code;
  }
  const jump = slug => '<a href="' + slug + '.html#method-references">' + pages.get(slug).title + '</a>';
  const list = [];
  for (const [slug, entry] of Object.entries(methods)) {
    const topic = pages.get(slug);
    if (!topic) throw Error("Missing manual topic " + slug);
    const ids = new Set();
    const notes = entry.notes.map(note => {
      if (!note[lang] || !note.refs.length) throw Error("Missing method or references for " + slug);
      const links = note.refs.map(id => {
        if (!refs.has(id)) throw Error("Unknown reference " + slug + "/" + id);
        ids.add(id);
        if (!uses.has(id)) uses.set(id, new Set());
        uses.get(id).add(slug);
        return '<a href="references.html#' + id + '">[' + id + ']</a>';
      });
      return "<p>" + escape(note[lang]) + " " + links.join(" ") + "</p>";
    });
    const authors = [...ids].sort().map(id => {
      const ref = refs.get(id);
      const label = local(types[ref.basis] ?? ["出典記録あり", "Documented citation"]);
      return '<li>[' + id + '] ' + label + ' · <a href="' + escape(ref.url) + '">' + escape(ref.title) + '</a></li>';
    });
    topic.body += '<h2 id="method-references">' + local(["計算法と参考文献", "Methods and references"]) +
      '</h2>' + notes.join("") + "<ul>" + authors.join("") + "</ul>" +
      "<details><summary>" + local(["実装ファイル", "Implementation files"]) + "</summary><ul>" +
      entry.files.map(path => "<li>" + file(path) + "</li>").join("") + "</ul></details>";
    list.push(jump(slug));
  }
  const bibliography = pages.get("references");
  bibliography.body += "<p>" + list.join(" · ") + "</p>";
  for (const [section, label] of Object.entries(sections)) {
    bibliography.body += '<h2 id="' + section + '">' + local(label) + '</h2>';
    for (const ref of publications.filter(r => r.section === section)) {
      if (!uses.has(ref.id)) throw Error("Unused reference " + ref.id);
      const basis = types[ref.basis] ? local(types[ref.basis]) :
        local(["出典記録あり", "Documented citation"]) + " · " + file(ref.basis);
      bibliography.body += '<div class="manual-reference" id="' + ref.id + '"><p><strong>[' +
        ref.id + ']</strong> <a href="' + escape(ref.url) + '">' + escape(ref.title) +
        '</a></p><p>' + basis + ' · ' + [...uses.get(ref.id)].map(jump).join(" · ") + '</p></div>';
    }
  }
  for (const r of publications) if (!sections[r.section]) throw Error("Unknown section for " + r.id);
}
