/* vocab.js — tạo thẻ flashcard tiếng Anh ngay khi đọc.
   Bôi đen bên PDF -> chọn Từ + Nghĩa đang làm việc rồi thêm Ví dụ / Quan hệ (tiếng Anh).
   Bôi đen bên JSON -> chọn Từ + Nghĩa, chọn đúng dòng để điền tiếng Việt, rồi Chốt.
   Mỗi ví dụ / quan hệ là 1 object {en, vi} nên 2 bên không bao giờ lệch nhau.
   Xuất Excel 3 sheet: vocab, CauVi, relate. */
(() => {
  "use strict";
  const KEY = "vocab_en_db_v1";
  const FILE = "vocabdb/vocab-en.json"; // trên repo dữ liệu sách (riêng tư)
  const REL = [["〔類〕", "đồng nghĩa"], ["〔対〕", "trái nghĩa"], ["〔関〕", "liên quan"],
               ["〔名〕", "danh từ"], ["〔動〕", "động từ"], ["〔形〕", "tính từ"], ["〔副〕", "trạng từ"]];

  let migrated = false;
  let db = load();
  let selRich = "";
  let lastRect = null, selText = "", unsaved = migrated, saveTimer = null, saving = false, syncing = false;
  let fileHandle = null, pendingHandle = null, pip = null;

  // Dữ liệu chỉ nằm trong RAM + file JSON do người dùng chọn. Bản cũ từng lưu trong localStorage
  // chỉ được đọc 1 lần để chuyển sang file, rồi xoá khỏi trình duyệt sau khi đã lưu file thành công.
  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY));
      if (d && Array.isArray(d.cards) && d.cards.length) {
        migrated = true;
        return { cards: d.cards, current: d.current || null, deleted: d.deleted || {} };
      }
    } catch (e) {}
    return { cards: [], current: null, deleted: {} };
  }
  function store() { scheduleSave(); }
  function changed(card) {
    if (card) card.updatedAt = Date.now();
    unsaved = true;
    scheduleSave();
    showSaveState();
  }

  const current = () => db.cards.find((c) => c.id === db.current) || null;
  const clean = (s) => s.replace(/-\s*\n\s*/g, "").replace(/\s+/g, " ").trim();
  const cleanWord = (s) => clean(s).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N})]+$/gu, "");
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const nextNo = () => db.cards.reduce((m, c) => Math.max(m, parseInt(c.stt, 10) || 0), 0) + 1;
  const h = (s) => String(s || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function addCard(word, stt) {
    // nguồn: chương đang mở ở cột JSON + trang PDF đang đọc (để nối thẻ về đúng trang sách)
    let chapter = "", page = "";
    try { chapter = (state.json && state.json.chapter) || ""; page = state.panes.A.pageNum || ""; } catch (e) {}
    const card = { id: newId(), stt: stt || String(nextNo()), word, ipa: "", meaning: "", hanviet: "", note: "",
                   chapter, page, examples: [], relations: [], updatedAt: Date.now() };
    db.cards.push(card);
    db.current = card.id;
    changed(card);
    return card;
  }

  // Cùng 1 từ, nghĩa khác: 5 -> 5a, 5b, 5c…
  function addSense(card) {
    const base = String(parseInt(card.stt, 10) || nextNo());
    const same = db.cards.filter((c) => String(parseInt(c.stt, 10)) === base);
    if (card.stt === base) { card.stt = base + "a"; card.updatedAt = Date.now(); }
    let i = 1;
    while (same.some((c) => c.stt === base + String.fromCharCode(97 + i))) i++;
    const n = addCard(card.word, base + String.fromCharCode(97 + i));
    n.ipa = card.ipa; n.chapter = card.chapter; n.page = card.page;
    changed(n);
    return n;
  }

  async function fetchIpa(card) {
    if (!card.word || /\s/.test(card.word) || card.ipa) return;
    try {
      const r = await fetch("https://api.dictionaryapi.dev/api/v2/entries/en/" + encodeURIComponent(card.word.toLowerCase()));
      if (!r.ok) return;
      const e = (await r.json())[0];
      const ipa = e.phonetic || (e.phonetics || []).map((p) => p.text).find(Boolean);
      if (ipa && !card.ipa) { card.ipa = ipa; changed(card); render(); }
    } catch (err) { /* mất mạng -> nhập tay / bôi từ PDF */ }
  }

  // ---------- Thêm từ bên PDF ----------
  function fromPdf(kind, relType) {
    const text = selText;
    if (!text) return;
    if (kind === "word") {
      const w = cleanWord(text);
      const found = db.cards.find((c) => c.word.toLowerCase() === w.toLowerCase());
      if (found) { db.current = found.id; store(); toast(`Đã có "${w}" — chọn làm thẻ hiện tại`); }
      else { fetchIpa(addCard(w)); toast(`Thẻ mới: ${w}`); }
    } else {
      const c = current();
      if (!c) return toast("Chưa có thẻ nào — bấm ＋Từ trước");
      if (kind === "sense") { const n = addSense(c); render(); return toast(`Nghĩa mới ${n.stt}: ${n.word}`); }
      if (kind === "ipa") c.ipa = clean(text);
      if (kind === "example") c.examples.push({ en: clean(text), vi: "" });
      if (kind === "relation") c.relations.push({ type: relType, en: clean(text), vi: "" });
      changed(c);
      toast(`Đã thêm vào "${c.word}"`);
    }
    render(); // thanh nổi và vùng bôi đen giữ nguyên, bấm tiếp ＋Nghĩa / ＋Ví dụ… ngay
  }

  // ---------- Chọn từ / nghĩa đang làm việc (dùng chung thanh nổi PDF và popup JSON) ----------
  // Thẻ = 1 nghĩa của 1 từ (STT 1a, 1b…). Chưa "chốt" thì còn nằm trong danh sách chọn.
  const base = (c) => String(parseInt(c.stt, 10));
  const isOpen = (c) => !c.done || c.id === db.current;

  function targetHtml() {
    if (!current()) {
      const open = db.cards.filter((c) => !c.done);
      db.current = open.length ? open[open.length - 1].id : null;
    }
    const cur = current();
    const words = new Map();
    db.cards.filter(isOpen).forEach((c) => {
      const b = base(c);
      if (!words.has(b)) words.set(b, []);
      words.get(b).push(c);
    });
    if (!words.size) return `<div class="vb-target-empty">Chưa có từ đang mở — bôi từ bên PDF rồi bấm ＋Từ</div>`;
    const cb = cur ? base(cur) : "";
    const wo = [...words].map(([b, cs]) => `<option value="${b}" ${b === cb ? "selected" : ""}>${b}. ${h(cs[0].word)}</option>`).join("");
    const so = (words.get(cb) || []).map((c) => {
      const suf = c.stt.slice(base(c).length);
      const lab = (suf || "—") + ": " + (c.meaning ? c.meaning.slice(0, 18) : "chưa có nghĩa");
      return `<option value="${c.id}" ${c.id === db.current ? "selected" : ""}>${h(lab)}</option>`;
    }).join("");
    return `<div class="vb-target"><select data-tw title="Từ">${wo}</select><select data-ts title="Nghĩa">${so}</select></div>`;
  }

  function refreshTargets() { row.querySelector(".vb-target-slot").innerHTML = targetHtml(); }

  function onTarget(e) {
    const d = e.target.dataset;
    if (d.tw !== undefined) {
      const cs = db.cards.filter((c) => base(c) === e.target.value);
      const c = cs.find((x) => !x.done) || cs[0];
      if (c) db.current = c.id;
    } else if (d.ts !== undefined) db.current = e.target.value;
    else return;
    store();
    render();
    if (!viPop.classList.contains("hidden") && lastRect) showViPop(lastRect);
  }

  // Chốt = xong, ẩn khỏi danh sách chọn (nghĩa nào cũng chốt riêng; chốt hết các nghĩa thì từ ẩn theo).
  // Bấm lại ở bảng 🗂 ("Mở lại") để đưa về danh sách.
  function toggleDone() {
    const c = current();
    if (!c) return;
    if (c.done) { c.done = false; changed(c); render(); return toast(`Đã mở lại ${c.stt} "${c.word}"`); }
    c.done = true;
    const open = db.cards.filter((x) => !x.done);
    db.current = (open.find((x) => base(x) === base(c)) || open[open.length - 1] || c).id;
    changed(c);
    render();
    toast(`Đã chốt ${c.stt} "${c.word}"`);
  }

  // Giữ đậm/nghiêng/highlight/gạch chân của đoạn bôi đen dưới dạng ký hiệu
  function richText(range, text) {
    const root = range.commonAncestorContainer, doc = root.ownerDocument || document;
    const nodes = [], w = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    if (root.nodeType === 3) nodes.push(root);
    else while (w.nextNode()) if (range.intersectsNode(w.currentNode)) nodes.push(w.currentNode);
    const runs = [];
    nodes.forEach((n) => {
      const s = n.data.slice(n === range.startContainer ? range.startOffset : 0, n === range.endContainer ? range.endOffset : n.data.length);
      if (!s.trim()) return;
      let marks = "";
      for (let e = n.parentElement; e && e.id !== "jsonContent"; e = e.parentElement) {
        const t = e.tagName, st = e.getAttribute("style") || "", cls = String(e.className);
        const add = (m) => { if (!marks.includes(m)) marks += m; };
        if (t === "STRONG" || t === "B" || t === "TH") add("**");
        if (t === "EM" || t === "I") add("*");
        if (/underline/i.test(cls + st)) add("++");
        else if (t === "MARK" || /highlight|hl-mark/i.test(cls)) add("==");
      }
      const last = runs[runs.length - 1];
      if (last && last.marks === marks) last.s += s; else runs.push({ s, marks });
    });
    let out = "", pos = 0;
    runs.forEach(({ s, marks }) => {
      const k = s.trim(), i = text.indexOf(k, pos);
      if (!marks || i < 0) return;
      out += text.slice(pos, i) + marks + k + [...marks.match(/\*\*|\*|==|\+\+/g)].reverse().join("");
      pos = i + k.length;
    });
    return out + text.slice(pos);
  }

  // Thanh định dạng của cửa sổ thẻ: bọc/bỏ ký hiệu quanh chữ đang chọn trong ô
  const HL = { "": "#F7E27A", g: "#A8D5BA", b: "#AED0F0", p: "#F4B6C2" };
  const FMT = 'textarea, input[data-f="meaning"]';
  let lastField = null, fmtBar = null;
  function wrapSel(open, close) {
    const el = lastField;
    if (!el || !el.isConnected) return toast("Bôi đen chữ trong ô trước đã");
    const a = el.selectionStart, b = el.selectionEnd, v = el.value;
    if (a === b) return toast("Bôi đen chữ trong ô trước đã");
    if (v.slice(a - open.length, a) === open && v.slice(b, b + close.length) === close) {
      el.setRangeText(v.slice(a, b), a - open.length, b + close.length, "select"); // bấm lần nữa để bỏ
    } else {
      el.setRangeText(open + v.slice(a, b) + close, a, b);
      el.setSelectionRange(a + open.length, b + open.length);
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function ensureBar() {
    const body = panel.querySelector(".vb-body");
    if (!body || (fmtBar && fmtBar.parentNode === body)) return;
    if (!fmtBar) {
      fmtBar = body.ownerDocument.createElement("div");
      fmtBar.style.cssText = "position:sticky;top:0;z-index:2;display:flex;gap:4px;padding:3px 0;background:#fff";
      const add = (label, style, open, close) => {
        const x = fmtBar.ownerDocument.createElement("button");
        x.type = "button";
        x.textContent = label;
        x.style.cssText = "min-width:28px;color:#000;border:1px solid #bbb;border-radius:4px;background:#fff;" + style;
        x.addEventListener("pointerdown", (e) => e.preventDefault()); // giữ nguyên vùng đang chọn
        x.addEventListener("mousedown", (e) => e.preventDefault());
        x.addEventListener("click", (e) => { e.stopPropagation(); wrapSel(open, close); });
        fmtBar.appendChild(x);
      };
      add("B", "font-weight:700", "**", "**");
      add("I", "font-style:italic", "*", "*");
      add("U", "text-decoration:underline", "++", "++");
      Object.entries(HL).forEach(([k, c]) => add("H", "background:" + c, k ? "==" + k + ":" : "==", "=="));
    }
    body.prepend(fmtBar);
  }

  // Dòng xem trước (đậm, highlight thật) dưới mỗi ô có ký hiệu
  function paintPreview() {
    ensureBar();
    panel.querySelectorAll('[data-f="meaning"], [data-f="note"], [data-l]').forEach((el) => {
      let p = el.nextElementSibling;
      if (!p || !p.classList.contains("vb-prev")) p = null;
      if (!/\*[^*\n]+\*|==[^\n]+?==|\+\+[^\n]+?\+\+/.test(el.value)) { if (p) p.remove(); return; }
      if (!p) {
        p = el.ownerDocument.createElement("div");
        p.className = "vb-prev";
        p.style.cssText = "white-space:pre-wrap;padding:2px 5px;border-left:3px solid #ccc;margin:2px 0";
        el.after(p);
      }
      if (p.dataset.src === el.value) return;
      p.dataset.src = el.value;
      p.innerHTML = h(el.value)
        .replace(/\*\*([^\n]+?)\*\*/g, "<strong>$1</strong>")
        .replace(/\*([^*\n]+?)\*/g, "<em>$1</em>")
        .replace(/==(?:([gbp]):)?([^\n]+?)==/g, (_, k, s) => `<mark style="background:${HL[k || ""]};color:#000">${s}</mark>`)
        .replace(/\+\+([^\n]+?)\+\+/g, "<u>$1</u>");
    });
  }

  // ---------- Điền tiếng Việt từ bên JSON ----------
  function fromJson(target, idx) {
    const c = current();
    if (!c || !selText) return;
    const v = clean(selRich);
    const join = (old) => (old ? old + "; " + v : v);
    // Ghi chú giữ nguyên ngắt dòng; mỗi lần thêm nằm trên dòng mới
    const lines = selRich.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join("\n");
    if (target === "meaning") c.meaning = join(c.meaning);
    else if (target === "note") c.note = c.note ? c.note + "\n" + lines : lines;
    else c[target][idx].vi = v;
    changed(c);
    render();
    viPop.classList.add("hidden");
    window.getSelection().removeAllRanges();
    toast(`Đã điền vào ${c.stt} "${c.word}"`);
  }

  function showViPop(rect) {
    lastRect = rect;
    const c = current();
    let html = `<div class="vb-pop-t">${targetHtml()}</div>`;
    if (c && db.cards.some(isOpen)) {
      const btn = (t, i, label, filled) => `<button data-t="${t}" data-i="${i}" class="${filled ? "filled" : ""}">${filled ? "✓ " : ""}${label}</button>`;
      html += btn("meaning", 0, "Nghĩa tiếng Việt", c.meaning);
      c.examples.forEach((x, i) => (html += btn("examples", i, `Ví dụ ${i + 1}: ${h(x.en)}`, x.vi)));
      c.relations.forEach((x, i) => (html += btn("relations", i, `${x.type} ${h(x.en)}`, x.vi)));
      html += btn("note", 0, "Ghi chú", c.note);
    }
    viPop.innerHTML = html;
    viPop.classList.remove("hidden");
    let top = rect.bottom + 10;
    if (top + viPop.offsetHeight > innerHeight - 8) top = Math.max(8, rect.top - viPop.offsetHeight - 10);
    viPop.style.top = top + "px";
    viPop.style.left = Math.max(8, Math.min(rect.left, innerWidth - viPop.offsetWidth - 8)) + "px";
  }

  function onSelectionEnd(e) {
    if (e.target.closest && e.target.closest("#vbViPop, #vbPanel, #hlToolbar")) return;
    setTimeout(() => {
      const sel = window.getSelection();
      const text = sel && !sel.isCollapsed ? sel.toString().trim() : "";
      if (!text) return viPop.classList.add("hidden");
      const node = sel.getRangeAt(0).commonAncestorContainer;
      const el = node.nodeType === 1 ? node : node.parentElement;
      selText = text;
      selRich = el.closest("#jsonContent") ? richText(sel.getRangeAt(0), text) : text;
      if (el.closest("#jsonContent") && !el.closest("textarea,input")) showViPop(sel.getRangeAt(0).getBoundingClientRect());
      else {
        viPop.classList.add("hidden");
        refreshTargets();
        // thanh nổi có thêm 1 hàng nút -> kéo lại vào trong màn hình
        const tb = document.getElementById("hlToolbar");
        const r = tb.getBoundingClientRect();
        if (r.bottom > innerHeight - 8) tb.style.top = Math.max(8, sel.getRangeAt(0).getBoundingClientRect().top - r.height - 10) + "px";
        if (r.right > innerWidth - 8) tb.style.left = Math.max(8, innerWidth - r.width - 8) + "px";
      }
    }, 30);
  }

  // ---------- Bảng thẻ ----------
  function render() {
    refreshTargets();
    const c = current();
    showSaveState();
    if (panel.classList.contains("hidden")) return;
    const opts = db.cards.slice().reverse().map((x) => `<option value="${x.id}" ${x.id === db.current ? "selected" : ""}>${x.done ? "✓ " : ""}${h(x.stt)}. ${h(x.word)}</option>`).join("");
    let body = `<select id="vbSelect">${opts || "<option>(chưa có thẻ)</option>"}</select>`;
    if (c) {
      const inp = (f, label, val, ph) => `<label>${label}<input data-f="${f}" value="${h(val)}" placeholder="${ph || ""}"></label>`;
      body += `<div class="vb-grid">${inp("stt", "STT", c.stt)}${inp("word", "Từ", c.word)}${inp("ipa", "Cách đọc (IPA)", c.ipa)}${inp("hanviet", "Hán Tự", c.hanviet, "để trống")}</div>
        <div class="vb-grid">${inp("chapter", "Chương", c.chapter)}${inp("page", "Trang", c.page)}</div>
        ${inp("meaning", "Nghĩa", c.meaning)}<label>Ghi chú<textarea data-f="note" rows="3">${h(c.note)}</textarea></label>`;
      const list = (kind, title) => {
        body += `<div class="vb-title">${title} <button data-add="${kind}">＋</button></div>`;
        c[kind].forEach((x, i) => {
          const type = kind === "relations" ? `<select data-type="${i}">${(REL.some(([v]) => v === x.type) ? REL : [[x.type, ""], ...REL]).map(([v, l]) => `<option value="${h(v)}" ${v === x.type ? "selected" : ""}>${h(v)} ${l}</option>`).join("")}</select>` : `<span>${i + 1}.</span>`;
          body += `<div class="vb-item"><div class="vb-head">${type}<button data-del="${kind}" data-i="${i}">✕</button></div>
            <textarea rows="2" data-k="${kind}" data-i="${i}" data-l="en" placeholder="Tiếng Anh">${h(x.en)}</textarea>
            <textarea rows="2" data-k="${kind}" data-i="${i}" data-l="vi" placeholder="Tiếng Việt">${h(x.vi)}</textarea></div>`;
        });
      };
      list("examples", "Câu ví dụ");
      list("relations", "Quan hệ");
      body += `<div class="vb-actions"><button data-cmd="sense">＋ Nghĩa khác của từ này</button><button data-cmd="done" class="done">${c.done ? "↺ Mở lại" : "✓ Chốt"}</button><button data-cmd="delete">Xoá thẻ</button></div>`;
    }
    $body.innerHTML = body;
  }

  // ---------- Nhập / xuất Excel ----------
  async function loadXlsx() {
    if (!window.XLSX) {
      await new Promise((ok, fail) => {
        const s = document.createElement("script");
        s.src = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";
        s.onload = ok; s.onerror = fail;
        document.head.appendChild(s);
      }).catch(() => toast("Không tải được thư viện Excel (cần mạng)"));
    }
    return !!window.XLSX;
  }

  // Đọc file Excel cũ vào danh sách thẻ. Trùng STT + từ -> lấy theo file.
  // Trùng STT nhưng khác từ -> file giữ STT, thẻ trên máy được đánh số lại.
  function parseXlsx(wb) {
    const rows = (name) => (wb.Sheets[name] ? XLSX.utils.sheet_to_json(wb.Sheets[name], { defval: "" }) : []);
    const str = (v) => String(v ?? "").trim();
    const map = new Map();
    rows("vocab").forEach((r) => {
      const stt = str(r.STT), word = str(r.Kanji);
      if (stt && word) map.set(stt, { stt, word, ipa: str(r.Hiragana), meaning: str(r.Nghia), hanviet: str(r["Hán Tự"]),
        note: str(r["Ghi chú"]), audio: str(r.audio), done: true, chapter: str(r.chapter), page: r.page === "" ? "" : (Number(r.page) || str(r.page)), examples: [], relations: [] });
    });
    const each = (name, fn) => {
      let stt = "";
      rows(name).forEach((r) => {
        stt = str(r.STT) || stt;
        const c = map.get(stt);
        if (c && (str(r.jp) || str(r.vi))) fn(c, str(r.jp), str(r.vi), str(r.audio));
      });
    };
    each("CauVi", (c, en, vi, audio) => c.examples.push({ en, vi, audio }));
    each("relate", (c, en, vi) => {
      const m = en.match(/^(〔[^〕]*〕)\s*(.*)$/);
      c.relations.push({ type: m ? m[1] : "", en: m ? m[2] : en, vi });
    });
    return [...map.values()];
  }

  async function importXlsx(file, handle) {
    if (!(await loadXlsx())) return;
    let list;
    try { list = parseXlsx(XLSX.read(await file.arrayBuffer())); }
    catch (e) { return toast("Không đọc được file Excel"); }
    if (!list.length) return toast("File không có sheet vocab với cột STT, Kanji");
    if (!confirm(`Nhập ${list.length} thẻ từ "${file.name}"? Thẻ trùng STT và từ sẽ lấy theo file.`)) return;
    rememberXlsx(file.name, handle);
    const base = (c) => String(parseInt(c.stt, 10));
    const fromFile = new Set();
    list.forEach((n) => {
      const same = db.cards.find((c) => c.stt === n.stt && c.word.toLowerCase() === n.word.toLowerCase());
      if (same) { Object.assign(same, n, { updatedAt: Date.now() }); fromFile.add(same); }
      else { const card = { id: newId(), ...n, updatedAt: Date.now() }; db.cards.push(card); fromFile.add(card); }
    });
    // số STT đã thuộc về từ khác trong file -> đánh số lại thẻ trên máy (các nghĩa a/b/c đi cùng nhau)
    const owner = new Set([...fromFile].map((c) => base(c) + "|" + c.word.toLowerCase()));
    const used = new Set([...fromFile].map(base));
    const groups = new Map();
    db.cards.filter((c) => !fromFile.has(c) && used.has(base(c)) && !owner.has(base(c) + "|" + c.word.toLowerCase()))
      .forEach((c) => {
        const old = base(c);
        if (!groups.has(old)) groups.set(old, String(nextNo()));
        c.stt = groups.get(old) + c.stt.replace(/^\d+/, "");
        c.updatedAt = Date.now();
      });
    const open = db.cards.filter((c) => !c.done);
    if (open.length) db.current = open[open.length - 1].id;
    changed();
    render();
    toast(`Đã nhập ${list.length} thẻ`);
  }

  // Nhớ file Excel đã nhập để lúc xuất mặc định đúng tên và thư mục đó
  let xlsxSrc = null; // { name, handle }
  idb((st) => st.get("xlsx")).then((v) => { xlsxSrc = xlsxSrc || v || null; }).catch(() => {});
  function rememberXlsx(name, handle) {
    xlsxSrc = { name, handle: handle || null };
    idb((st) => st.put(xlsxSrc, "xlsx")).catch(() => {});
  }
  async function pickImport() {
    if (!HAS_FS) return fileIn.click();
    let hd;
    try { [hd] = await showOpenFilePicker({ types: [{ description: "Excel", accept: { "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"] } }] }); } catch (e) { return; }
    importXlsx(await hd.getFile(), hd);
  }

  async function exportXlsx() {
    if (!db.cards.length) return toast("Chưa có thẻ nào");
    const name = (xlsxSrc && xlsxSrc.name) || "vocab-en.xlsx";
    let out = null;
    if (HAS_FS) { // mở hộp thoại ngay khi vừa bấm, trước mọi việc chờ khác
      const opt = { suggestedName: name, types: [{ description: "Excel", accept: { "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"] } }] };
      try {
        try { out = await showSaveFilePicker(xlsxSrc && xlsxSrc.handle ? { ...opt, startIn: xlsxSrc.handle } : opt); }
        catch (e) { if (e.name === "AbortError") return; out = await showSaveFilePicker(opt); }
      } catch (e) { if (e.name !== "AbortError") toast("Không mở được hộp thoại lưu: " + e.message); return; }
    }
    if (!(await loadXlsx())) return;
    const cards = db.cards.slice().sort((a, b) => String(a.stt).localeCompare(String(b.stt), undefined, { numeric: true }));
    const vocab = [["STT", "Kanji", "Hiragana", "Nghia", "Hán Tự", "Ghi chú", "audio", "chapter", "page"]];
    const cau = [["STT", "idx", "jp", "vi", "audio"]];
    const rel = [["STT", "idx", "jp", "vi"]];
    cards.forEach((c) => {
      vocab.push([c.stt, c.word, c.ipa, c.meaning, c.hanviet, c.note, c.audio || "", c.chapter || "", c.page || ""]);
      c.examples.forEach((x, i) => cau.push([i ? "" : c.stt, i + 1, x.en, x.vi, x.audio || ""]));
      c.relations.forEach((x, i) => rel.push([i ? "" : c.stt, i + 1, `${x.type} ${x.en}`.trim(), x.vi]));
    });
    const wb = XLSX.utils.book_new();
    [["vocab", vocab, [8, 24, 20, 45, 12, 40, 10, 10, 6]], ["CauVi", cau, [8, 5, 60, 60, 10]], ["relate", rel, [8, 5, 40, 45]]]
      .forEach(([name, rows, w]) => {
        const ws = XLSX.utils.aoa_to_sheet(rows);
        ws["!cols"] = w.map((wch) => ({ wch }));
        XLSX.utils.book_append_sheet(wb, ws, name);
      });
    if (!out) return XLSX.writeFile(wb, name);
    try {
      const w = await out.createWritable();
      await w.write(XLSX.write(wb, { bookType: "xlsx", type: "array" }));
      await w.close();
      rememberXlsx(out.name, out);
      toast(`Đã lưu ${out.name}`);
    } catch (e) { toast("Lỗi lưu Excel: " + e.message); }
  }

  // ---------- Đồng bộ GitHub (gộp theo id, bản sửa mới hơn thắng) ----------
  async function sync() {
    if (syncing) return;
    syncing = true;
    try {
      const cfg = await GH.getConfig();
      if (!cfg || !cfg.token) return status("Chưa cấu hình GitHub (nút ☁ trên cùng)");
      const bcfg = GH.bookRepoCfg(cfg);
      status("Đang đồng bộ…");
      const path = GH.fullPath(bcfg, FILE);
      const file = await GH.getFile(bcfg, path);
      // file > 1MB: API thường trả content rỗng -> phải tải dạng raw, nếu không sẽ ghi đè mất thẻ
      if (file && !file.content) file.content = new TextDecoder().decode((await GH.getBinaryFile(bcfg, path)).bytes);
      const remote = file ? JSON.parse(file.content) : { cards: [], deleted: {} };
      const deleted = { ...(remote.deleted || {}), ...db.deleted };
      const map = new Map((remote.cards || []).map((c) => [c.id, c]));
      db.cards.forEach((c) => { const r = map.get(c.id); if (!r || (c.updatedAt || 0) >= (r.updatedAt || 0)) map.set(c.id, c); });
      const merged = [...map.values()].filter((c) => !deleted[c.id]);
      const out = JSON.stringify({ cards: merged, deleted }, null, 1);
      db.cards = merged; db.deleted = deleted;
      if (!current()) db.current = merged.length ? merged[merged.length - 1].id : null;
      const needPush = !file || file.content !== out;
      scheduleSave();
      if (needPush) {
        await GH.putTextFile(bcfg, FILE, out, "Cập nhật thẻ từ vựng", file ? file.sha : null);
      }
      status(`Đã đồng bộ (${merged.length} thẻ)`);
      if (!panel.contains(panel.ownerDocument.activeElement)) render();
    } catch (e) {
      status("Lỗi đồng bộ: " + e.message);
    } finally { syncing = false; }
  }

  // ---------- File lưu (File System Access API: Chrome/Edge máy tính) ----------
  const HAS_FS = "showOpenFilePicker" in window && "showSaveFilePicker" in window;
  const PICK = { types: [{ description: "Thẻ từ vựng (JSON)", accept: { "application/json": [".json"] } }] };
  // Chỉ nhớ "địa chỉ" file (handle) trong 1 IndexedDB riêng vài trăm byte, không chứa dữ liệu thẻ.
  function idb(fn) {
    return new Promise((ok, fail) => {
      const r = indexedDB.open("vocab_en_file", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("h");
      r.onerror = () => fail(r.error);
      r.onsuccess = () => {
        const tx = r.result.transaction("h", "readwrite");
        const q = fn(tx.objectStore("h"));
        tx.oncomplete = () => ok(q && q.result);
        tx.onerror = () => fail(tx.error);
      };
    });
  }
  const rememberHandle = (hd) => idb((st) => st.put(hd, "file")).catch(() => {});
  const recallHandle = () => idb((st) => st.get("file")).catch(() => null);
  const fileJson = () => JSON.stringify({ version: 1, cards: db.cards, current: db.current, deleted: db.deleted }, null, 1);

  function scheduleSave() {
    if (!fileHandle) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 800);
  }
  async function saveNow() {
    clearTimeout(saveTimer);
    if (!fileHandle) return false;
    if (saving) { scheduleSave(); return false; }
    saving = true;
    try {
      if ((await fileHandle.queryPermission({ mode: "readwrite" })) !== "granted") { status("Mất quyền ghi file — bấm 💾 Lưu để cấp lại"); return false; }
      const w = await fileHandle.createWritable();
      await w.write(fileJson());
      await w.close();
      unsaved = false;
      if (migrated) { try { localStorage.removeItem(KEY); } catch (e) {} migrated = false; }
      return true;
    } catch (e) { status("Lỗi lưu file: " + e.message); return false; }
    finally { saving = false; showSaveState(); }
  }

  function mergeIn(d) {
    const map = new Map(db.cards.map((c) => [c.id, c]));
    (d.cards || []).forEach((c) => { const m = map.get(c.id); if (!m || (c.updatedAt || 0) > (m.updatedAt || 0)) map.set(c.id, c); });
    db.deleted = { ...(d.deleted || {}), ...db.deleted };
    db.cards = [...map.values()].filter((c) => !db.deleted[c.id]);
  }
  // keep = true: gộp vào thẻ đang có (thẻ thêm trước khi gắn file); false: thay hẳn bằng nội dung file
  function loadText(text, keep) {
    let d;
    try { d = JSON.parse(text.trim() ? text : '{"cards":[]}'); } catch (e) { return false; }
    if (!d || !Array.isArray(d.cards)) return false;
    if (keep) mergeIn(d);
    else db = { cards: d.cards, current: d.current || null, deleted: d.deleted || {} };
    if (!current()) { const open = db.cards.filter((c) => !c.done); const pool = open.length ? open : db.cards; db.current = pool.length ? pool[pool.length - 1].id : null; }
    render();
    return true;
  }

  async function useHandle(hd) {
    if ((await hd.requestPermission({ mode: "readwrite" })) !== "granted") return status("Chưa được cấp quyền ghi file");
    const text = await (await hd.getFile()).text();
    const keep = !fileHandle && db.cards.length > 0;
    if (!loadText(text, keep)) return toast("File này không phải dữ liệu thẻ từ vựng");
    fileHandle = hd; pendingHandle = null;
    rememberHandle(hd);
    unsaved = keep || migrated;
    await saveNow();
    toast(`Đã mở ${hd.name} (${db.cards.length} thẻ)`);
  }
  async function openFile() {
    if (!HAS_FS) return panel.querySelector("#vbJson").click();
    let hd;
    try { [hd] = await showOpenFilePicker(PICK); } catch (e) { return; }
    useHandle(hd).catch((e) => status("Không mở được file: " + e.message));
  }
  async function newFile() {
    if (!HAS_FS) return downloadJson();
    let hd;
    try { hd = await showSaveFilePicker({ suggestedName: "vocab-en.json", ...PICK }); } catch (e) { return; }
    fileHandle = hd; pendingHandle = null;
    rememberHandle(hd);
    unsaved = true;
    if (await saveNow()) toast(`Đã tạo ${hd.name}`);
  }
  function downloadJson() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([fileJson()], { type: "application/json" }));
    a.download = "vocab-en.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    unsaved = false;
    if (migrated) { try { localStorage.removeItem(KEY); } catch (e) {} migrated = false; }
    showSaveState();
  }
  async function saveClick() {
    if (!HAS_FS) return downloadJson();
    if (!fileHandle) return pendingHandle ? resume() : newFile();
    if ((await fileHandle.requestPermission({ mode: "readwrite" })) !== "granted") return;
    if (await saveNow()) toast("Đã lưu file");
  }
  function resume() {
    if (pendingHandle) return useHandle(pendingHandle).catch((e) => status("Không mở được file (đã bị xoá/di chuyển?): " + e.message));
  }
  function showSaveState() {
    const el = panel.querySelector("#vbFileName");
    if (!el) return;
    const name = fileHandle ? fileHandle.name : pendingHandle ? pendingHandle.name : "";
    el.textContent = fileHandle ? `📄 ${name} — ${unsaved ? "● chưa lưu" : "✓ đã lưu"}`
      : pendingHandle ? `📄 ${name} — chờ cấp quyền`
      : `Chưa chọn file lưu${unsaved || db.cards.length ? " — dữ liệu chưa được lưu!" : ""}`;
    el.classList.toggle("warn", !fileHandle && (unsaved || db.cards.length > 0));
    panel.querySelector("#vbResume").hidden = !pendingHandle;
    $count.textContent = (db.cards.length || "") + (unsaved || pendingHandle ? "●" : "");
  }

  // ---------- Giao diện ----------
  const make = (id, cls, html) => {
    const el = document.createElement("div");
    el.id = id; el.className = cls; el.innerHTML = html || "";
    document.body.appendChild(el);
    return el;
  };
  const viPop = make("vbViPop", "vb-pop hidden");
  const toastEl = make("vbToast", "vb-toast hidden");
  const panel = make("vbPanel", "vb-panel hidden",
    `<div class="vb-bar" title="Kéo để di chuyển bảng"><b>⠿ Thẻ từ vựng</b><button id="vbPop" title="Tách bảng ra cửa sổ riêng — kéo được sang màn hình khác">⧉</button><button id="vbSync" title="Gộp & đẩy lên GitHub (thủ công)">⟳</button><button id="vbImport">Nhập Excel</button><button id="vbExport">Xuất Excel</button><input type="file" id="vbFile" accept=".xlsx,.xls" hidden><button id="vbClose">✕</button></div>
     <div class="vb-file"><span id="vbFileName"></span><span class="vb-file-btns"><button id="vbResume" hidden>▶ Mở lại</button><button id="vbOpen" title="Mở file JSON đã lưu">📂 Mở</button><button id="vbSave" title="Lưu ngay (lần đầu: chọn nơi lưu file)">💾 Lưu</button><button id="vbSaveAs" title="Lưu thành file khác">Lưu thành…</button></span><input type="file" id="vbJson" accept=".json,application/json" hidden></div>
     <div class="vb-status" id="vbStatus"></div><div class="vb-body" id="vbBody"></div>`);
  const $body = panel.querySelector("#vbBody");
  const status = (s) => (panel.querySelector("#vbStatus").textContent = s);
  let toastTimer;
  function toast(s) {
    status(s);
    toastEl.textContent = s; toastEl.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 1800);
  }

  const row = document.createElement("span");
  row.className = "vb-row";
  row.innerHTML = `<div class="vb-target-slot"></div><button class="hl-act-btn add" data-vb="word">＋Từ</button><button class="hl-act-btn" data-vb="ipa">IPA</button>
    <button class="hl-act-btn" data-vb="example">＋Ví dụ</button>
    <button class="hl-act-btn" data-vb="sense" title="Tạo nghĩa a, b, c… (ô trống) cho từ đang chọn">＋Nghĩa</button>
    <select class="hl-act-btn" id="vbRelType"><option value="">＋Quan hệ…</option>${REL.map(([v, l]) => `<option value="${v}">${v} ${l}</option>`).join("")}</select>`;
  document.getElementById("hlToolbar").appendChild(row);
  row.addEventListener("mousedown", (e) => { if (e.target.tagName !== "SELECT") e.preventDefault(); });
  row.addEventListener("click", (e) => { const b = e.target.closest("[data-vb]"); if (b) fromPdf(b.dataset.vb); });
  row.querySelector("#vbRelType").addEventListener("change", (e) => {
    if (e.target.value) fromPdf("relation", e.target.value);
    e.target.value = "";
  });

  const openBtn = document.createElement("button");
  openBtn.className = "icon-btn vb-open"; openBtn.title = "Thẻ từ vựng";
  openBtn.innerHTML = `🗂<small></small>`;
  document.querySelector(".topbar-actions").prepend(openBtn);
  const $count = openBtn.querySelector("small");
  openBtn.addEventListener("click", () => {
    if (pip) return;
    panel.classList.toggle("hidden");
    render();
    if (pendingHandle && !panel.classList.contains("hidden")) resume(); // cần 1 cú bấm để trình duyệt cho phép mở lại file
  });
  // Nút nổi riêng, dùng được cả khi đã thu gọn thanh trên cùng
  const fab = make("vbFab", "vb-fab", "🗂");
  fab.addEventListener("click", () => openBtn.click());

  viPop.addEventListener("mousedown", (e) => { if (e.target.tagName !== "SELECT") e.preventDefault(); });
  viPop.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.t) fromJson(b.dataset.t, +b.dataset.i);
  });
  viPop.addEventListener("change", onTarget);
  row.addEventListener("change", onTarget);
  document.addEventListener("mouseup", onSelectionEnd);
  document.addEventListener("touchend", onSelectionEnd);

  panel.querySelector("#vbClose").addEventListener("click", () => { if (pip) pip.close(); panel.classList.add("hidden"); });
  panel.querySelector("#vbOpen").addEventListener("click", openFile);
  panel.querySelector("#vbSave").addEventListener("click", saveClick);
  panel.querySelector("#vbSaveAs").addEventListener("click", newFile);
  panel.querySelector("#vbResume").addEventListener("click", resume);
  panel.querySelector("#vbJson").addEventListener("change", async (e) => {
    const f = e.target.files[0]; e.target.value = "";
    if (!f) return;
    if (!loadText(await f.text(), db.cards.length > 0)) return toast("File này không phải dữ liệu thẻ từ vựng");
    unsaved = true; showSaveState(); toast(`Đã mở ${f.name} (${db.cards.length} thẻ)`);
  });
  window.addEventListener("beforeunload", (e) => { if (unsaved || (!fileHandle && db.cards.length)) { e.preventDefault(); e.returnValue = ""; } });

  // Tách bảng ra cửa sổ riêng để kéo sang màn hình khác (Chrome/Edge: cửa sổ nổi luôn trên cùng;
  // trình duyệt khác: cửa sổ popup thường).
  async function popOut() {
    if (pip) return pip.close();
    let w;
    try {
      if (window.documentPictureInPicture) w = await documentPictureInPicture.requestWindow({ width: 400, height: 680 });
      else w = window.open("", "vbPanel", "popup,width=400,height=680");
    } catch (e) { w = null; }
    if (!w) return toast("Trình duyệt chặn cửa sổ phụ — cho phép popup cho trang này rồi thử lại");
    [...document.styleSheets].forEach((ss) => {
      try {
        const st = w.document.createElement("style");
        st.textContent = [...ss.cssRules].map((r) => r.cssText).join("\n");
        w.document.head.appendChild(st);
      } catch (e) { if (ss.href) { const l = w.document.createElement("link"); l.rel = "stylesheet"; l.href = ss.href; w.document.head.appendChild(l); } }
    });
    w.document.title = "Thẻ từ vựng";
    w.document.body.append(panel);
    panel.classList.add("in-pip");
    panel.classList.remove("hidden");
    pip = w;
    render();
    w.addEventListener("pagehide", () => {
      document.body.append(panel);
      panel.classList.remove("in-pip");
      pip = null;
    });
  }
  panel.querySelector("#vbPop").addEventListener("click", popOut);

  // Kéo bảng bằng thanh tiêu đề; kéo góc dưới phải để đổi cỡ (máy tính). Nhớ vị trí lần sau.
  const RECT_KEY = "vocab_en_panel_rect";
  function applyRect(r) {
    const w = Math.min(Math.max(r.width, 260), innerWidth - 8), hh = Math.min(Math.max(r.height, 180), innerHeight - 8);
    Object.assign(panel.style, {
      width: w + "px", height: hh + "px", right: "auto", bottom: "auto",
      left: Math.min(Math.max(4, r.left), innerWidth - w - 4) + "px",
      top: Math.min(Math.max(4, r.top), innerHeight - hh - 4) + "px",
    });
  }
  const saveRect = () => {
    if (pip) return;
    try { const r = panel.getBoundingClientRect(); if (r.width) localStorage.setItem(RECT_KEY, JSON.stringify({ left: r.left, top: r.top, width: r.width, height: r.height })); } catch (e) {}
  };
  try { const r = JSON.parse(localStorage.getItem(RECT_KEY)); if (r && r.width) applyRect(r); } catch (e) {}
  const bar = panel.querySelector(".vb-bar");
  let drag = null;
  bar.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button") || pip) return;
    const r = panel.getBoundingClientRect();
    applyRect(r);
    drag = { x: e.clientX - r.left, y: e.clientY - r.top };
    bar.setPointerCapture(e.pointerId);
  });
  bar.addEventListener("pointermove", (e) => {
    if (drag) applyRect({ left: e.clientX - drag.x, top: e.clientY - drag.y, width: panel.offsetWidth, height: panel.offsetHeight });
  });
  ["pointerup", "pointercancel"].forEach((ev) => bar.addEventListener(ev, () => { drag = null; }));
  panel.addEventListener("pointerup", saveRect);
  window.addEventListener("resize", () => { if (panel.style.left && !pip) applyRect(panel.getBoundingClientRect()); });
  const fileIn = panel.querySelector("#vbFile");
  panel.querySelector("#vbImport").addEventListener("click", pickImport);
  fileIn.addEventListener("change", () => { if (fileIn.files[0]) importXlsx(fileIn.files[0]); fileIn.value = ""; });
  panel.querySelector("#vbExport").addEventListener("click", exportXlsx);
  panel.querySelector("#vbSync").addEventListener("click", sync);
  // phím tắt của app (←/→…) không được ăn phím khi đang gõ trong bảng
  panel.addEventListener("keydown", (e) => e.stopPropagation());
  panel.addEventListener("input", paintPreview);
  panel.addEventListener("focusin", (e) => { if (e.target.matches(FMT)) lastField = e.target; });
  new MutationObserver(paintPreview).observe(panel, { childList: true, subtree: true });
  paintPreview();
  panel.addEventListener("input", (e) => {
    const c = current(), t = e.target, d = t.dataset;
    if (!c) return;
    if (d.f) c[d.f] = t.type === "checkbox" ? t.checked : t.value;
    else if (d.k) c[d.k][+d.i][d.l] = t.value;
    else return;
    changed(c);
  });
  panel.addEventListener("change", (e) => {
    const c = current(), t = e.target;
    if (t.id === "vbSelect") { db.current = t.value; store(); render(); }
    else if (t.dataset.type !== undefined && c) { c.relations[+t.dataset.type].type = t.value; changed(c); }
    else if (t.dataset.f === "word" || t.dataset.f === "stt" || t.dataset.f === "done") render();
  });
  panel.addEventListener("click", (e) => {
    const c = current(), d = e.target.dataset;
    if (!c) return;
    if (d.add) c[d.add].push(d.add === "relations" ? { type: "〔類〕", en: "", vi: "" } : { en: "", vi: "" });
    else if (d.del) { if (!confirm("Xoá dòng này?")) return; c[d.del].splice(+d.i, 1); }
    else if (d.cmd === "done") return toggleDone();
    else if (d.cmd === "sense") addSense(c);
    else if (d.cmd === "delete") {
      if (!confirm(`Xoá thẻ "${c.word}"?`)) return;
      db.deleted[c.id] = Date.now();
      db.cards = db.cards.filter((x) => x.id !== c.id);
      db.current = db.cards.length ? db.cards[db.cards.length - 1].id : null;
    } else return;
    changed(c);
    render();
  });

  render();
  showSaveState();
  // Mở lại phiên trước: nhớ file lần trước, tự đọc nếu trình duyệt còn quyền, không thì chờ 1 cú bấm ▶
  (async () => {
    if (!HAS_FS) return;
    const hd = await recallHandle();
    if (!hd) return;
    pendingHandle = hd;
    try {
      if ((await hd.queryPermission({ mode: "readwrite" })) === "granted") {
        const keep = db.cards.length > 0;
        if (loadText(await (await hd.getFile()).text(), keep)) { fileHandle = hd; pendingHandle = null; unsaved = keep; if (keep) saveNow(); }
      }
    } catch (e) { status("Không mở được file lần trước — bấm 📂 Mở để chọn lại"); }
    showSaveState();
  })();
})();
