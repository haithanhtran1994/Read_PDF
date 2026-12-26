/* app.js — PDF Dual Reader
   - Pane A: mở PDF, hiển thị bằng pdf.js. Text layer cho phép bôi đen chọn text.
     Khi chọn text: hiện toolbar (Highlight / Gạch chân / Add) NGAY DƯỚI đoạn chọn.
     "Add" mở 1 bảng ghi chú kéo-thả-tự-do; bấm "Thêm" sẽ đẩy ghi chú lên GitHub
     (data/notes.json trong repo) qua GH (js/github.js).
   - Pane B: đọc dữ liệu JSON (bản dịch + phân tích ngữ pháp/slang/idiom/collocation)
     theo từng trang, chia theo book/chapter, lấy trực tiếp từ GitHub
     (data/<book>/<chapter>.json). Có mục lục chọn book/chapter, chuyển trang,
     bật/tắt hiển thị Dịch / Phân tích / Cả hai, và sửa nội dung rồi đẩy lại lên GitHub.
   - Nút "Nhập & đẩy dữ liệu lên GitHub": chọn 1 thư mục JSON trên máy (Windows/Chrome)
     rồi tự động đẩy từng file lên data/<book>/ trên GitHub.
   - Topbar và thanh công cụ từng pane có thể ẩn/hiện (thu gọn) để tiết kiệm diện tích
     màn hình nhỏ (iPhone). Ranh giới giữa 2 cột có thể kéo để đổi kích thước.
     PDF hỗ trợ pinch-zoom 2 ngón tay. Cả 2 pane hỗ trợ vuốt trái/phải để chuyển trang
     (phân biệt với cuộn dọc bình thường).
*/

// Ghi chú: pdf.js từ bản 4.x trở đi CHỈ phát hành dạng ES module (.mjs), không còn bản
// <script> toàn cục cũ. Nên pdf.js được nạp bằng <script type="module"> ở index.html
// (gán ra window.pdfjsLib), và dòng cấu hình workerSrc dưới đây được dời vào init()
// (chạy sau khi trang đã parse xong, chắc chắn window.pdfjsLib đã sẵn sàng) thay vì
// chạy ngay khi app.js được nạp như trước.

const state = {
  layout: "horizontal",
  splitRatio: null, // % chiều rộng/cao dành cho paneA, null = mặc định 50/50
  viewMode: "both", // both | a (chỉ PDF) | b (chỉ JSON)
  panesSwapped: false, // đổi vị trí hiển thị 2 cột (không đổi bố cục ngang/dọc)
  readingProgress: {}, // { [pdfId]: {name, page, numPages, source, updatedAt} } — trang đang đọc dở của từng file PDF
  panes: {
    A: {
      name: null, pdfDoc: null, pageNum: 1, numPages: 0, scale: null,
      source: null,           // { type: "device", size } | { type: "github", path }
      pdfId: null,            // định danh ổn định để lưu/đọc highlight
      viewport: null,         // viewport pdf.js của lần render gần nhất (dùng để đổi tọa độ)
      highlightsByPage: {},   // { [pageNum]: [ {id, page, mode, color, quads, createdAt} ] }
      search: { query: "", matches: [], index: -1 }, // tìm kiếm trong TRANG hiện tại (không lưu lại)
    },
  },
  pdfBrowse: { stack: [{ path: "", repoCfg: null }] }, // ngăn xếp thư mục khi mở PDF từ GitHub; repoCfg=null nghĩa là đang ở gốc (chưa chọn repo nào)
  activeRange: null,
  activeText: "",
  activeSlot: null,
  activePage: null,
  hlMode: "highlight",
  hlColor: "#F7E27A",
  jsonHlColor: "#F7E27A",
  addTextMode: false,   // đang bật chế độ "chấm 1 điểm trên PDF để thêm text" hay không
  textBoxesVisible: true, // đang hiện hay đang tạm ẩn toàn bộ text đã thêm lên PDF (nút "👁")
  textFontSize: 14,     // cỡ chữ dùng lần gần nhất trong popup "Thêm text" (đơn vị PDF, không đổi theo zoom)
  jsonMarksByBook: {}, // { [book]: [ {id, chapter, page, field, text, occurrenceIndex, type, color} ] }
  jsonMarksNeedPersist: false, // true khi vừa tự dịch xong ít nhất 1 mark kiểu cũ (start/end) trong lượt render này
  dragging: null,
  json: {
    book: null,
    chapter: null,
    raw: null,        // toàn bộ object JSON gốc (giữ nguyên field khác ngoài "pages")
    pages: [],       // mảng page object đã sort theo số trang
    pageIdx: 0,       // vị trí hiện tại trong mảng pages (0-based)
    modes: ["summary"], // các phần đang được tích hiển thị: summary | translation | analysis | exercises
    activeField: null,  // "summary" | "translation" — vùng vừa bôi đen để Highlight/Gạch chân
    activeRange: null,
    editing: false,
  },
  tocBook: null, // book đang chọn dở trong drawer mục lục
  toc: { bookRepoByName: new Map() }, // book name -> repoCfg (nhớ sách nào ở repo nào khi gộp nhiều repo)
  jsonAudio: {
    cache: new Map(),   // "book/chapter/filename" -> blob URL (giữ lại trong session, khỏi tải lại)
    currentKey: null,   // key của file audio đang gán vào thẻ <audio> hiện tại
    rate: 1,            // tốc độ phát hiện tại
    autoNext: false,    // tự phát audio trang kế tiếp khi trang hiện tại phát xong
    repeat: false,      // lặp lại audio trang hiện tại (dùng thẻ <audio loop> có sẵn của trình duyệt)
  },
};

const AUDIO_RATE_CYCLE = [1, 1.25, 1.5, 2, 0.75];

const JSON_MODE_KEYS = ["summary", "translation", "analysis", "exercises"];
const JSON_MODE_LABEL = { summary: "Tóm tắt", translation: "Dịch", analysis: "Phân tích", exercises: "Bài tập" };

function hasMode(k) { return state.json.modes.includes(k); }

// Đổi cấu hình cũ (chuỗi "all"/"translation"...) sang mảng mới
function normalizeModes(m) {
  if (Array.isArray(m)) {
    const r = JSON_MODE_KEYS.filter((k) => m.includes(k));
    return r.length ? r : ["summary"];
  }
  if (m === "all") return JSON_MODE_KEYS.slice();
  if (JSON_MODE_KEYS.includes(m)) return [m];
  return ["summary"];
}

const $ = (sel) => document.querySelector(sel);

const els = {
  splitContainer: $("#splitContainer"),
  paneResizer: $("#paneResizer"),
  btnLayout: $("#btnLayout"),
  btnSwapPanes: $("#btnSwapPanes"),
  btnGithubStatus: $("#btnGithubStatus"),
  btnImport: $("#btnImport"),
  hlToolbar: $("#hlToolbar"),
  addPanel: $("#addPanel"),
  addPanelHandle: $("#addPanelHandle"),
  addTextOriginal: $("#addTextOriginal"),
  addVocab: $("#addVocab"),
  addGrammar: $("#addGrammar"),
  addNote: $("#addNote"),
  addTranslation: $("#addTranslation"),
  addStatus: $("#addStatus"),
  textAddPanel: $("#textAddPanel"),
  textAddPanelHandle: $("#textAddPanelHandle"),
  textAddInput: $("#textAddInput"),
  textAddStatus: $("#textAddStatus"),
  githubOverlay: $("#githubOverlay"),
  githubConfigPanel: $("#githubConfigPanel"),
  // Pane B / JSON
  paneBTitle: $("#paneBTitle"),
  pageIndB: $("#pageIndB"),
  jsonContent: $("#jsonContent"),
  emptyB: $("#emptyB"),
  modeToggle: $("#modeToggle"),
  btnJsonEdit: $("#btnJsonEdit"),
  audioBar: $("#audioBar"),
  jsonAudioEl: $("#jsonAudioEl"),
  btnAudioBack5: $("#btnAudioBack5"),
  btnAudioFwd5: $("#btnAudioFwd5"),
  btnAudioSpeed: $("#btnAudioSpeed"),
  btnAudioRepeat: $("#btnAudioRepeat"),
  btnAudioAutoNext: $("#btnAudioAutoNext"),
  btnOpenToc: $("#btnOpenToc"),
  tocOverlay: $("#tocOverlay"),
  tocPanel: $("#tocPanel"),
  tocBookList: $("#tocBookList"),
  tocChapterWrap: $("#tocChapterWrap"),
  tocChapterList: $("#tocChapterList"),
  tocStatus: $("#tocStatus"),
  tocHint: $("#tocHint"),
  // Import
  importOverlay: $("#importOverlay"),
  importPanel: $("#importPanel"),
  importBookName: $("#importBookName"),
  importLog: $("#importLog"),
};

function paneEls(slot) {
  return {
    fileInput: $(`#file${slot}`),
    title: $(`#pane${slot}Title`),
    scroll: $(`#scroll${slot}`),
    pageWrap: $(`#pageWrap${slot}`),
    canvas: $(`#canvas${slot}`),
    textLayer: $(`#textLayer${slot}`),
    highlightLayer: $(`#highlightLayer${slot}`),
    pageInd: $(`#pageInd${slot}`),
    empty: $(`#empty${slot}`),
    toolbar: $(`#pane${slot}`).querySelector(".pane-toolbar"),
  };
}

// ---------- Khởi tạo ----------
async function init() {
  if (!window.pdfjsLib) {
    // Script module nạp pdf.js chưa xong kịp (hiếm khi xảy ra vì module luôn chạy
    // trước DOMContentLoaded, nhưng phòng hờ) — đợi tối đa vài giây.
    for (let i = 0; i < 50 && !window.pdfjsLib; i++) await new Promise((r) => setTimeout(r, 100));
  }
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.worker.min.mjs";

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("service-worker.js").catch(() => {});
  }

  const uiState = await Store.getUiState();
  if (uiState && uiState.layout) setLayout(uiState.layout, false);
  if (uiState && uiState.splitRatio) applySplitRatio(uiState.splitRatio);
  if (uiState && uiState.panesSwapped) setPanesSwapped(true, false);
  if (uiState && uiState.viewMode) setViewMode(uiState.viewMode, false);
  if (uiState && uiState.collapse) applyCollapseState(uiState.collapse);

  const cfg = await Store.getConfig();
  updateGhStatus(!!(cfg && cfg.owner && cfg.repo && cfg.token));

  const pe = paneEls("A");
  pe.fileInput.addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (file) openPdfFile("A", file);
  });
  pe.toolbar.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => handlePaneNav("A", btn.dataset.act));
  });
  $("#btnOpenPdfGithub").addEventListener("click", openPdfPicker);
  bindPdfPicker();
  bindSearchBar("A");
  bindPdfOutline();
  const speakBtn = $("#btnSpeakA");
  // Bấm vào nút Đọc thường làm trình duyệt HỦY vùng bôi đen đang chọn (vì mousedown/touchstart
  // chuyển focus sang nút) -> lúc click chạy thì window.getSelection() đã rỗng, tưởng nhầm là
  // "không chọn gì" nên đọc nhầm cả trang / đoạn khác. Chặn hành vi mặc định đó để giữ nguyên
  // vùng đang bôi đen cho tới khi đọc xong việc kiểm tra trong toggleSpeak().
  speakBtn.addEventListener("mousedown", (e) => e.preventDefault());
  speakBtn.addEventListener("touchstart", (e) => e.preventDefault(), { passive: false });
  speakBtn.addEventListener("click", () => toggleSpeak("A"));

  // Tải tiến độ đọc (trang đang đọc dở của từng file PDF) TRƯỚC khi mở lại PDF lần trước,
  // để loadPdfIntoPane biết mở đúng trang đã đọc dở thay vì luôn về trang 1.
  await loadReadingProgress();

  // Khôi phục PDF đã mở lần trước (lưu trong IndexedDB), kèm nguồn gốc (device/github)
  // để biết đọc/ghi highlight đúng chỗ.
  const saved = await Store.getPdf("A");
  if (saved && saved.blob) {
    try {
      await openPdfBlob("A", saved.blob, saved.name, saved.source || { type: "device" });
      // An toàn cho lúc khởi động app (đặc biệt PWA standalone trên iOS): layout của
      // .pane-scroll đôi khi CHƯA ổn định xong tại thời điểm render lần đầu này (clientWidth
      // đọc sai/lệch), khiến trang PDF hiển thị sai kích thước (đen xì) cho tới khi có 1 thao
      // tác khác vô tình làm trình duyệt tính lại layout. Đợi chắc chắn đã qua ít nhất 1 khung
      // hình đã layout+paint xong rồi tính lại kích thước 1 lần nữa cho chắc.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => { fitAndRender("A", true).catch(() => {}); });
      });
    } catch (e) { /* bỏ qua nếu lỗi */ }
  }

  els.btnLayout.addEventListener("click", () => {
    setLayout(state.layout === "horizontal" ? "vertical" : "horizontal", true);
  });
  const btnView = $("#btnView");
  if (btnView) btnView.addEventListener("click", cycleViewMode);
  document.addEventListener("keydown", (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "v" || e.key === "V")) { e.preventDefault(); cycleViewMode(); }
  });
  els.btnSwapPanes.addEventListener("click", () => {
    setPanesSwapped(!state.panesSwapped, true);
  });

  bindPageJump("A");
  bindPageJump("B");
  bindSelectionHandlers();
  bindHlToolbar();
  bindAddPanel();
  bindAddTextTool();
  bindGithubConfig();
  bindJsonPane();
  bindLocalJsonOpen();
  bindImportPanel();
  bindCollapsibleBars();
  bindResizer();
  bindAudioControls();
  // Phím ←/→ (và mọi phím tắt khác) nay do js/shortcuts.js xử lý — gán được trong bảng ⌨.
  bindDictPopup();
  bindPinchZoom("A");
  bindSwipeNav($("#scrollA"), "A", false);
  bindSwipeNav($("#scrollB"), "B", true);

  // Khôi phục book/chapter/mode đã đọc lần trước
  if (uiState && uiState.json) state.json.modes = normalizeModes(uiState.json.modes || uiState.json.mode);
  setJsonModeButton();
  if (uiState && uiState.json && uiState.json.book && uiState.json.chapter) {
    loadChapter(uiState.json.book, uiState.json.chapter, uiState.json.pageIdx || 0).catch(() => {});
  }

  window.addEventListener("resize", debounce(() => {
    if (state.panes.A.pdfDoc) fitAndRender("A", true);
  }, 250));
}

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

function persistJsonUiState() {
  Store.saveUiState({
    layout: state.layout,
    splitRatio: state.splitRatio,
    panesSwapped: state.panesSwapped,
    viewMode: state.viewMode,
    collapse: getCollapseState(),
    json: {
      book: state.json.book,
      chapter: state.json.chapter,
      pageIdx: state.json.pageIdx,
      modes: state.json.modes,
    },
  }).catch(() => {});
}

// ---------- Layout ----------
function setLayout(layout, persist) {
  state.layout = layout;
  els.splitContainer.classList.remove("layout-horizontal", "layout-vertical");
  els.splitContainer.classList.add(layout === "vertical" ? "layout-vertical" : "layout-horizontal");
  if (persist) persistJsonUiState();
  setTimeout(() => { if (state.panes.A.pdfDoc) fitAndRender("A", true); }, 50);
}

// Bấm vào số trang (vd 8/176) -> ô nhỏ để gõ số trang cần nhảy tới (cho cả PDF và JSON)
function bindPageJump(slot) {
  const ind = $(`#pageInd${slot}`);
  if (!ind) return;
  ind.classList.add("jumpable");
  ind.title = "Bấm để nhập số trang cần nhảy tới";
  ind.addEventListener("click", () => {
    if (ind.nextSibling && ind.nextSibling.classList && ind.nextSibling.classList.contains("page-jump")) return;
    if (slot === "B" && state.json.editing) return;
    const total = slot === "A" ? state.panes.A.numPages : (state.json.pages ? state.json.pages.length : 0);
    if (!total) return;
    const cur = slot === "A" ? state.panes.A.pageNum : state.json.pageIdx + 1;
    const inp = document.createElement("input");
    inp.type = "number"; inp.className = "page-jump"; inp.min = 1; inp.max = total; inp.value = cur;
    inp.setAttribute("aria-label", "Nhảy tới trang");
    ind.style.display = "none";
    ind.after(inp);
    inp.focus(); inp.select();
    let done = false;
    const close = (go) => {
      if (done) return; done = true;
      const n = parseInt(inp.value, 10);
      inp.remove(); ind.style.display = "";
      if (!go || !Number.isFinite(n)) return;
      const t = Math.min(total, Math.max(1, n));
      if (slot === "A") {
        const pane = state.panes.A;
        if (t !== pane.pageNum) { pane.pageNum = t; fitAndRender("A", false); }
      } else {
        const j = state.json;
        if (t - 1 !== j.pageIdx) { j.pageIdx = t - 1; renderJsonPage(); persistJsonUiState(); }
      }
    };
    inp.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") close(true);
      else if (e.key === "Escape") close(false);
    });
    inp.addEventListener("blur", () => close(false));
  });
}

// Chế độ hiển thị: cả hai / chỉ PDF / chỉ JSON (thuần CSS, 2 cột vẫn tồn tại trong DOM)
function setViewMode(mode, persist) {
  if (mode !== "a" && mode !== "b") mode = "both";
  state.viewMode = mode;
  els.splitContainer.classList.toggle("view-a", mode === "a");
  els.splitContainer.classList.toggle("view-b", mode === "b");
  const b = $("#btnView");
  if (b) {
    b.dataset.mode = mode;
    b.title = "Đang hiển thị: " + (mode === "a" ? "chỉ PDF" : mode === "b" ? "chỉ JSON" : "cả hai") + " — bấm để đổi (Alt+V)";
  }
  if (persist) persistJsonUiState();
  setTimeout(() => { if (state.panes.A.pdfDoc) fitAndRender("A", true); }, 50);
}
function cycleViewMode() {
  setViewMode(state.viewMode === "both" ? "a" : state.viewMode === "a" ? "b" : "both", true);
}

// Đổi VỊ TRÍ hiển thị 2 cột cho nhau (cột PDF <-> cột JSON), khác với "Đổi bố cục"
// (chỉ đổi ngang/dọc). Thuần CSS (order), không đụng gì tới ID/logic của từng cột nên
// mọi chức năng khác (tìm kiếm, đọc to, mục lục, ghi chú...) vẫn hoạt động y nguyên.
function setPanesSwapped(swapped, persist) {
  state.panesSwapped = swapped;
  els.splitContainer.classList.toggle("swapped", swapped);
  if (els.btnSwapPanes) els.btnSwapPanes.classList.toggle("active", swapped);
  if (persist) persistJsonUiState();
  setTimeout(() => { if (state.panes.A.pdfDoc) fitAndRender("A", true); }, 50);
}

// ---------- Thanh công cụ có thể ẩn/hiện (topbar + pane-toolbar) ----------
// Gộp 3 nút ẩn/hiện riêng lẻ (topbar, toolbar cột A, toolbar cột B) thành 1 nút
// duy nhất trên thanh mode-toggle: bấm 1 lần ẩn/hiện CẢ 3 cùng lúc.
function bindCollapsibleBars() {
  $("#btnToggleAllBars").addEventListener("click", () => {
    const allCollapsed = $("#topbar").classList.contains("collapsed")
      && $("#toolbarA").classList.contains("collapsed")
      && $("#toolbarB").classList.contains("collapsed");
    // Nếu tất cả đã thu gọn -> mở hết. Ngược lại (còn ít nhất 1 cái đang mở) -> thu gọn hết.
    setAllBarsCollapsed(!allCollapsed);
  });
}

function setAllBarsCollapsed(collapsed) {
  [$("#topbar"), $("#toolbarA"), $("#toolbarB")].forEach((el) => {
    if (el) el.classList.toggle("collapsed", collapsed);
  });
  const btn = $("#btnToggleAllBars");
  if (btn) btn.textContent = collapsed ? "⌄" : "⌃";
  persistJsonUiState();
  requestAnimationFrame(() => { if (state.panes.A.pdfDoc) fitAndRender("A", true); });
}

function getCollapseState() {
  return {
    topbar: $("#topbar").classList.contains("collapsed"),
    toolbarA: $("#toolbarA").classList.contains("collapsed"),
    toolbarB: $("#toolbarB").classList.contains("collapsed"),
  };
}

function applyCollapseState(c) {
  ["topbar", "toolbarA", "toolbarB"].forEach((id) => {
    if (!c[id]) return;
    const el = document.getElementById(id);
    if (el) el.classList.add("collapsed");
  });
  const btn = $("#btnToggleAllBars");
  if (btn) btn.textContent = (c.topbar && c.toolbarA && c.toolbarB) ? "⌄" : "⌃";
}

// ---------- Ranh giới có thể kéo để đổi kích thước 2 cột ----------
function applySplitRatio(ratio) {
  state.splitRatio = ratio;
  $("#paneA").style.flex = `0 0 ${ratio}%`;
  $("#paneB").style.flex = `0 0 ${100 - ratio}%`;
}

function bindResizer() {
  const resizer = els.paneResizer;
  const container = els.splitContainer;
  if (!resizer) return;
  let dragging = false;

  resizer.addEventListener("pointerdown", (e) => {
    dragging = true;
    resizer.setPointerCapture(e.pointerId);
  });
  resizer.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const rect = container.getBoundingClientRect();
    let ratio;
    if (state.layout === "vertical") {
      ratio = ((e.clientY - rect.top) / rect.height) * 100;
    } else {
      ratio = ((e.clientX - rect.left) / rect.width) * 100;
    }
    ratio = Math.min(85, Math.max(15, ratio));
    applySplitRatio(ratio);
  });
  ["pointerup", "pointercancel"].forEach((ev) =>
    resizer.addEventListener(ev, () => {
      if (!dragging) return;
      dragging = false;
      persistJsonUiState();
      if (state.panes.A.pdfDoc) fitAndRender("A", true);
    })
  );
}

// ---------- Vuốt trái/phải để chuyển trang (phân biệt với cuộn dọc) ----------
function bindSwipeNav(scrollEl, slot, isJson) {
  if (!scrollEl) return;
  const H_THRESHOLD = 50; // ngưỡng khoảng cách (px) để tính là 1 lần vuốt chuyển trang
  const DIR_THRESHOLD = 8; // ngưỡng để xác định hướng vuốt ban đầu
  let t = null;

  scrollEl.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) { t = null; return; }
    const touch = e.touches[0];
    t = { startX: touch.clientX, startY: touch.clientY, dx: 0, dir: null };
  }, { passive: true });

  scrollEl.addEventListener("touchmove", (e) => {
    if (!t || e.touches.length !== 1) return;
    const touch = e.touches[0];
    const dx = touch.clientX - t.startX;
    const dy = touch.clientY - t.startY;
    if (!t.dir) {
      if (Math.abs(dx) > DIR_THRESHOLD || Math.abs(dy) > DIR_THRESHOLD) {
        // Chỉ coi là vuốt ngang (chuyển trang) nếu rõ ràng ngang hơn dọc,
        // để không xung đột với việc cuộn lên/xuống bình thường.
        t.dir = Math.abs(dx) > Math.abs(dy) * 1.4 ? "h" : "v";
      }
    }
    if (t.dir === "h") {
      t.dx = dx;
      e.preventDefault(); // chặn kéo giật/cuộn ngang mặc định trong lúc vuốt chuyển trang
    }
  }, { passive: false });

  scrollEl.addEventListener("touchend", () => {
    if (t && t.dir === "h" && Math.abs(t.dx) > H_THRESHOLD) {
      // Vuốt ở BÊN NÀO cũng chuyển trang CẢ 2 bên cùng lúc (PDF + JSON), không riêng
      // bên vừa vuốt — khác với cặp nút ‹ › vẫn chỉ chuyển trang đúng bên có nút đó.
      const dir = t.dx < 0 ? "next" : "prev";
      handlePaneNav("A", dir);
      handleJsonNav(dir);
    }
    t = null;
  });
  scrollEl.addEventListener("touchcancel", () => { t = null; });
}

// ---------- Pinch-zoom 2 ngón tay (Pane A — PDF) ----------
function bindPinchZoom(slot) {
  const pe = paneEls(slot);
  let pinch = null;

  pe.scroll.addEventListener("touchstart", (e) => {
    if (e.touches.length === 2 && state.panes[slot].pdfDoc) {
      const [a, b] = e.touches;
      const dist = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
      pinch = { startDist: dist, startScale: state.panes[slot].scale || 1, pendingScale: null };
    } else if (e.touches.length !== 2) {
      pinch = null;
    }
  }, { passive: true });

  pe.scroll.addEventListener("touchmove", (e) => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    const [a, b] = e.touches;
    const dist = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
    const ratio = dist / pinch.startDist;
    let newScale = pinch.startScale * ratio;
    newScale = Math.min(4, Math.max(0.3, newScale));
    pinch.pendingScale = newScale;
    const visualRatio = newScale / (state.panes[slot].scale || 1);
    pe.pageWrap.style.transform = `scale(${visualRatio})`;
    pe.pageWrap.style.transformOrigin = "center center";
  }, { passive: false });

  const endPinch = () => {
    if (!pinch) return;
    pe.pageWrap.style.transform = "";
    if (pinch.pendingScale) {
      state.panes[slot].scale = pinch.pendingScale;
      fitAndRender(slot, false);
    }
    pinch = null;
  };
  pe.scroll.addEventListener("touchend", endPinch);
  pe.scroll.addEventListener("touchcancel", endPinch);
}

// ---------- Mở PDF (Pane A) ----------
async function openPdfFile(slot, file) {
  const buf = await file.arrayBuffer();
  const source = { type: "device", size: file.size };
  await loadPdfIntoPane(slot, buf, file.name, source);
  Store.savePdf(slot, file.name, file, source).catch(() => {});
}

async function openPdfBlob(slot, blob, name, source) {
  const buf = await blob.arrayBuffer();
  await loadPdfIntoPane(slot, buf, name, source || { type: "device", size: blob.size });
}

// Mở PDF lấy trực tiếp từ GitHub (thư mục cfg.pdfPrefix trong repo dữ liệu sách/PDF —
// mặc định cùng repo với app, hoặc 1 repo riêng nếu đã cấu hình "Repo dữ liệu sách/PDF").
// Cache-first: nếu file này đã từng mở, hiện NGAY từ bản lưu trên máy, khỏi chờ mạng —
// vì repo dữ liệu sách thường để Private nên GitHub không cache CDN được, tải chậm hơn
// repo public. Vẫn âm thầm tải lại phía sau để cập nhật cache cho lần mở kế tiếp.
// repoCfg (tuỳ chọn): dùng khi sách nằm ở 1 trong các repo phụ (xem listAllBookRepoCfgs) —
// showPdfDir đã tự dò đúng repo và truyền vào đây; không truyền thì mặc định dùng repo
// sách chính (GH.bookRepoCfg), giữ đúng hành vi cũ khi chỉ có 1 repo.
async function openPdfFromGithub(relPath, name, repoCfg) {
  const cfg = await Store.getConfig();
  if (!cfg || !cfg.owner || !cfg.repo || !cfg.token) {
    alert('Chưa cấu hình GitHub — mở "☁" ở góc trên để cấu hình trước.');
    return;
  }
  const source = { type: "github", path: relPath };

  const cached = await Store.getPdfBlob(relPath).catch(() => null);
  if (cached && cached.blob && cached.blob.size) {
    await openPdfBlob("A", cached.blob, name, source);
    Store.savePdf("A", name, cached.blob, source).catch(() => {});
    // Không chặn người dùng chờ — âm thầm kiểm tra bản mới nhất, chỉ cập nhật CACHE cho
    // lần sau (không tự tải lại PDF đang đọc dở, tránh giật hình/mất trang đang xem).
    refreshCachedPdfInBackground(relPath, name, cfg, repoCfg);
    return;
  }

  const bcfg = repoCfg || GH.bookRepoCfg(cfg);
  const file = await GH.getBinaryFile(bcfg, GH.fullPath(bcfg, relPath));
  if (!file) throw new Error("Không tìm thấy file trên GitHub.");
  const bytes = file.bytes;
  if (!bytes || !bytes.length) throw new Error("Tải file từ GitHub về nhưng rỗng — thử lại hoặc kiểm tra file trên GitHub.");
  await loadPdfIntoPane("A", bytes.buffer, name, source);
  // Lưu cache blob để mở lại nhanh/offline lần sau, kèm nguồn gốc github.
  const blob = new Blob([bytes], { type: "application/pdf" });
  Store.savePdf("A", name, blob, source).catch(() => {});
  Store.savePdfBlob(relPath, name, blob).catch(() => {});
}

async function refreshCachedPdfInBackground(relPath, name, cfg, repoCfg) {
  try {
    const bcfg = repoCfg || GH.bookRepoCfg(cfg);
    const file = await GH.getBinaryFile(bcfg, GH.fullPath(bcfg, relPath));
    const bytes = file && file.bytes;
    if (bytes && bytes.length) {
      const blob = new Blob([bytes], { type: "application/pdf" });
      Store.savePdfBlob(relPath, name, blob).catch(() => {});
    }
  } catch (e) {
    // Lỗi mạng lúc làm mới nền thì bỏ qua lặng lẽ — đã có bản cache hiển thị rồi.
  }
}

function computePdfId(name, source) {
  if (source && source.type === "github" && source.path) return `gh:${source.path}`;
  const size = (source && source.size) || 0;
  return `local:${name}:${size}`;
}

// ---------- Tiến độ đọc (trang đang đọc dở của TỪNG file PDF) ----------
// Lưu chung 1 file JSON trên GitHub (mặc định data/reading-progress.json, đổi được qua
// cfg.progressPath) để mở từ điện thoại hay PC đều thấy đúng trang đang đọc dở, không chỉ
// riêng máy đang dùng. Ghi có debounce để khỏi gọi GitHub API liên tục lúc lật trang nhanh.
let progressSaveTimer = null;
const READING_PROGRESS_DEBOUNCE_MS = 900;

function readingProgressRelPath(cfg) {
  return (cfg && cfg.progressPath) || "data/reading-progress.json";
}

function queueSaveReadingProgress(slot) {
  const pane = state.panes[slot];
  if (!pane.pdfDoc || !pane.pdfId) return;
  state.readingProgress[pane.pdfId] = {
    name: pane.name,
    page: pane.pageNum,
    numPages: pane.numPages,
    source: pane.source,
    updatedAt: new Date().toISOString(),
  };
  Store.saveReadingProgress(state.readingProgress).catch(() => {});
  clearTimeout(progressSaveTimer);
  progressSaveTimer = setTimeout(() => {
    persistReadingProgressToGithub().catch((e) => console.warn("Lưu tiến độ đọc lỗi:", e));
  }, READING_PROGRESS_DEBOUNCE_MS);
}

async function persistReadingProgressToGithub() {
  const cfg = await Store.getConfig();
  if (!cfg || !cfg.owner || !cfg.repo || !cfg.token) return;
  await GH.putJSONObject(cfg, readingProgressRelPath(cfg), state.readingProgress, "Cập nhật tiến độ đọc PDF");
}

// Tải tiến độ đọc: ưu tiên bản trên GitHub (nguồn "thật", đọc được từ mọi thiết bị),
// dùng bản cache local khi mất mạng/chưa cấu hình GitHub.
async function loadReadingProgress() {
  let map = (await Store.getReadingProgress().catch(() => null)) || {};
  const cfg = await Store.getConfig();
  if (cfg && cfg.owner && cfg.repo && cfg.token) {
    try {
      const remote = await GH.getJSONObject(cfg, readingProgressRelPath(cfg));
      if (remote && remote.data && typeof remote.data === "object") {
        map = remote.data;
        Store.saveReadingProgress(map).catch(() => {});
      }
    } catch (e) { /* offline hoặc chưa có file — dùng bản local đã có */ }
  }
  state.readingProgress = map;
}

async function loadPdfIntoPane(slot, arrayBuffer, name, source) {
  const pane = state.panes[slot];
  const pe = paneEls(slot);
  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
  const pdfDoc = await loadingTask.promise;
  pane.pdfDoc = pdfDoc;
  pane.numPages = pdfDoc.numPages;
  pane.scale = null; // sẽ auto-fit
  pane.name = name;
  pane.source = source || { type: "device" };
  pane.pdfId = computePdfId(name, pane.source);
  // Đọc dở tới trang nào lần trước thì mở lại đúng trang đó (nếu file này đã có tiến độ lưu lại)
  const savedProgress = state.readingProgress[pane.pdfId];
  const savedPage = savedProgress && Number.isFinite(savedProgress.page) ? savedProgress.page : 1;
  pane.pageNum = Math.min(Math.max(1, savedPage), pane.numPages);
  pane.highlightsByPage = {};
  pane.outline = undefined; // chưa biết có mục lục hay không, đang tải
  pe.title.textContent = name;
  pe.empty.classList.add("hidden");
  await fitAndRender(slot, true);
  loadHighlightsForPane(slot).catch(() => {});
  loadPdfOutline(slot).catch(() => { pane.outline = null; });
}

// ---------- Mục lục PDF (outline/bookmark nhúng sẵn trong file) ----------
async function loadPdfOutline(slot) {
  const pane = state.panes[slot];
  if (!pane.pdfDoc) return;
  try {
    const outline = await pane.pdfDoc.getOutline();
    pane.outline = (outline && outline.length) ? outline : null;
  } catch (e) {
    pane.outline = null;
  }
}

function bindPdfOutline() {
  $("#btnOutlineA").addEventListener("click", () => openPdfOutline("A"));
  $("#btnCloseOutline").addEventListener("click", closePdfOutline);
  $("#outlineOverlay").addEventListener("click", closePdfOutline);
}

// ---- Popup Từ điển (nhúng dictionary-app qua iframe, cùng domain nên nhúng thẳng
// được — dùng lại nguyên app tra cứu đã có, không viết lại logic quét/tra cứu riêng).
// Đường dẫn tương ứng đúng cấu trúc deploy hiện tại: .../Read_PDF/pdf-reader/ và
// .../Read_PDF/dictionary-app/ nằm ngang hàng nhau -> từ pdf-reader/index.html đi ra là "../dictionary-app/".
const DICT_APP_PATH = "../dictionary-app/index.html";

function bindDictPopup() {
  const overlay = $("#dictOverlay");
  const modal = $("#dictModal");
  const frame = $("#dictFrame");
  $("#btnOpenDict").addEventListener("click", () => {
    if (blockIfEditing()) return;
    // Nạp iframe lười — chỉ gán src lần bấm đầu tiên, các lần mở lại sau giữ nguyên
    // trạng thái đang tra cứu dở (từ khoá đang gõ, bộ lọc đang chọn...) trong session.
    if (!frame.src) frame.src = DICT_APP_PATH;
    overlay.classList.remove("hidden");
    modal.classList.remove("hidden");
  });
  const close = () => {
    overlay.classList.add("hidden");
    modal.classList.add("hidden");
  };
  $("#btnCloseDict").addEventListener("click", close);
  overlay.addEventListener("click", close);
}

function closePdfOutline() {
  $("#outlineOverlay").classList.add("hidden");
  $("#outlinePanel").classList.add("hidden");
}

async function openPdfOutline(slot) {
  const pane = state.panes[slot];
  const listEl = $("#outlineList");
  const statusEl = $("#outlineStatus");
  listEl.innerHTML = "";
  statusEl.textContent = "";
  $("#outlineOverlay").classList.remove("hidden");
  $("#outlinePanel").classList.remove("hidden");

  if (!pane.pdfDoc) { statusEl.textContent = "Chưa mở PDF nào ở cột này."; return; }
  if (pane.outline === undefined) {
    statusEl.textContent = "Đang tải mục lục…";
    await loadPdfOutline(slot);
  }
  if (!pane.outline) {
    statusEl.textContent = "PDF này không có mục lục nhúng sẵn (không phải file PDF nào cũng có).";
    return;
  }
  statusEl.textContent = "";
  renderOutlineList(listEl, pane.outline, slot, 0);
}

function renderOutlineList(container, items, slot, depth) {
  items.forEach((item) => {
    const btn = document.createElement("button");
    btn.className = "toc-item outline-item";
    btn.style.paddingLeft = (12 + depth * 16) + "px";
    btn.textContent = item.title ? item.title.trim() : "(không có tiêu đề)";
    btn.addEventListener("click", () => jumpToOutlineItem(slot, item));
    container.appendChild(btn);
    if (item.items && item.items.length) {
      renderOutlineList(container, item.items, slot, depth + 1);
    }
  });
}

async function jumpToOutlineItem(slot, item) {
  const pane = state.panes[slot];
  const statusEl = $("#outlineStatus");
  if (!pane.pdfDoc || !item.dest) return;
  try {
    let dest = item.dest;
    if (typeof dest === "string") dest = await pane.pdfDoc.getDestination(dest);
    if (!dest || !dest.length) return;
    const ref = dest[0];
    const pageIndex = (typeof ref === "object" && ref !== null)
      ? await pane.pdfDoc.getPageIndex(ref)
      : ref; // vài PDF cũ dùng số trang trực tiếp thay vì object ref
    pane.pageNum = pageIndex + 1;
    closePdfOutline();
    await fitAndRender(slot, true);
  } catch (e) {
    if (statusEl) statusEl.textContent = `Không nhảy được tới mục này: ${e.message}`;
  }
}

// ---------- Render PDF ----------
async function fitAndRender(slot, refit) {
  const pane = state.panes[slot];
  if (!pane.pdfDoc) return;
  const pe = paneEls(slot);
  const page = await pane.pdfDoc.getPage(pane.pageNum);

  if (refit || !pane.scale) {
    const base = page.getViewport({ scale: 1 });
    const availWidth = pe.scroll.clientWidth - 24;
    pane.scale = Math.max(0.3, availWidth / base.width);
  }

  const viewport = page.getViewport({ scale: pane.scale });
  pane.viewport = viewport; // dùng để đổi tọa độ khi tạo/khôi phục highlight
  const dpr = window.devicePixelRatio || 1;

  pe.canvas.width = Math.floor(viewport.width * dpr);
  pe.canvas.height = Math.floor(viewport.height * dpr);
  pe.canvas.style.width = viewport.width + "px";
  pe.canvas.style.height = viewport.height + "px";
  pe.pageWrap.style.width = viewport.width + "px";
  pe.pageWrap.style.height = viewport.height + "px";

  const ctx = pe.canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  await page.render({ canvasContext: ctx, viewport }).promise;

  pe.textLayer.innerHTML = "";
  pe.textLayer.style.width = viewport.width + "px";
  pe.textLayer.style.height = viewport.height + "px";
  pe.textLayer.style.setProperty("--scale-factor", pane.scale);
  const textContent = await page.getTextContent();
  pane.lastTextContent = textContent; // dùng lại khi tìm kiếm trong trang, khỏi getTextContent lại
  // pdf.js >= 4.x đã bỏ hàm renderTextLayer() cũ, thay bằng class TextLayer.
  const textLayerObj = new pdfjsLib.TextLayer({
    textContentSource: textContent,
    container: pe.textLayer,
    viewport,
  });
  await textLayerObj.render();

  if (pe.highlightLayer) {
    pe.highlightLayer.style.width = viewport.width + "px";
    pe.highlightLayer.style.height = viewport.height + "px";
    renderHighlightOverlay(slot);
  }

  // Đổi trang / zoom lại thì kết quả tìm kiếm cũ (nếu có) không còn khớp DOM nữa — reset.
  resetSearch(slot);

  pe.pageInd.textContent = `${pane.pageNum}/${pane.numPages}`;
  queueSaveReadingProgress(slot);
}

function handlePaneNav(slot, act) {
  const pane = state.panes[slot];
  if (!pane.pdfDoc) return;
  if (act === "prev" && pane.pageNum > 1) { pane.pageNum--; fitAndRender(slot, false); }
  if (act === "next" && pane.pageNum < pane.numPages) { pane.pageNum++; fitAndRender(slot, false); }
  if (act === "zoomIn") { pane.scale = Math.min(4, (pane.scale || 1) + 0.15); fitAndRender(slot, false); }
  if (act === "zoomOut") { pane.scale = Math.max(0.3, (pane.scale || 1) - 0.15); fitAndRender(slot, false); }
}

// ---------- Tìm kiếm trong TRANG hiện tại (Pane A) ----------
// Bọc lại textLayer sạch (chưa có <mark> tìm kiếm nào) từ cache textContent + viewport
// của lần render gần nhất, khỏi phải getPage/getTextContent lại từ PDF.
async function rebuildTextLayerOnly(slot) {
  const pane = state.panes[slot];
  const pe = paneEls(slot);
  if (!pane.viewport || !pane.lastTextContent) return;
  pe.textLayer.innerHTML = "";
  pe.textLayer.style.setProperty("--scale-factor", pane.scale);
  const textLayerObj = new pdfjsLib.TextLayer({
    textContentSource: pane.lastTextContent,
    container: pe.textLayer,
    viewport: pane.viewport,
  });
  await textLayerObj.render();
}

function bindSearchBar(slot) {
  const bar = $(`#searchBar${slot}`);
  const input = $(`#searchInput${slot}`);
  $(`#btnSearchToggle${slot}`).addEventListener("click", () => {
    const willOpen = bar.classList.contains("hidden");
    bar.classList.toggle("hidden");
    if (willOpen) { input.focus(); if (input.value.trim()) runSearch(slot); }
    else closeSearch(slot);
  });
  $(`#btnSearchClose${slot}`).addEventListener("click", () => { bar.classList.add("hidden"); closeSearch(slot); });
  $(`#btnSearchPrev${slot}`).addEventListener("click", () => stepSearch(slot, -1));
  $(`#btnSearchNext${slot}`).addEventListener("click", () => stepSearch(slot, 1));
  let debounceTimer = null;
  input.addEventListener("input", () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => runSearch(slot), 250);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); stepSearch(slot, e.shiftKey ? -1 : 1); }
    if (e.key === "Escape") { bar.classList.add("hidden"); closeSearch(slot); }
  });
}

async function runSearch(slot) {
  const pane = state.panes[slot];
  const input = $(`#searchInput${slot}`);
  const query = input.value.trim();
  await rebuildTextLayerOnly(slot); // luôn bắt đầu từ textLayer sạch trước khi đánh dấu lại
  pane.search = { query, matches: [], index: -1 };
  if (!query) { updateSearchCount(slot); return; }
  const pe = paneEls(slot);
  const ql = query.toLowerCase();
  const spans = Array.from(pe.textLayer.querySelectorAll("span"));
  const allMatches = [];
  spans.forEach((span) => {
    const node0 = span.firstChild;
    if (!node0 || node0.nodeType !== 3) return;
    const text = node0.nodeValue;
    const lower = text.toLowerCase();
    const positions = [];
    let idx = 0;
    while (true) {
      const found = lower.indexOf(ql, idx);
      if (found === -1) break;
      positions.push(found);
      idx = found + ql.length;
    }
    if (!positions.length) return;
    const spanWrappers = [];
    // Bọc từ phải sang trái trong span để offset các match còn lại không bị lệch sau khi tách text node
    for (let i = positions.length - 1; i >= 0; i--) {
      const start = positions[i];
      const end = start + query.length;
      const node = span.firstChild;
      if (!node || node.nodeType !== 3) continue;
      const range = document.createRange();
      try { range.setStart(node, start); range.setEnd(node, end); } catch (e) { continue; }
      const wrappers = [];
      wrapRangeNodes(range, () => {
        const m = document.createElement("mark");
        m.className = "search-hit";
        return m;
      }, wrappers);
      if (wrappers[0]) spanWrappers.unshift(wrappers[0]);
    }
    allMatches.push(...spanWrappers);
  });
  pane.search.matches = allMatches;
  pane.search.index = allMatches.length ? 0 : -1;
  updateSearchCount(slot);
  if (allMatches.length) focusSearchMatch(slot);
}

function stepSearch(slot, dir) {
  const pane = state.panes[slot];
  const n = pane.search.matches.length;
  if (!n) return;
  pane.search.index = (pane.search.index + dir + n) % n;
  focusSearchMatch(slot);
}

function focusSearchMatch(slot) {
  const pane = state.panes[slot];
  pane.search.matches.forEach((el) => el.classList.remove("active"));
  const el = pane.search.matches[pane.search.index];
  if (el) {
    el.classList.add("active");
    scrollMatchIntoView(slot, el);
  }
  updateSearchCount(slot);
}

// pdf.js chèn thêm 1 div nội bộ ("endOfContent") cao hơn nhiều so với khung trang thật
// vào bên trong .textLayer, để hỗ trợ kéo-chọn mượt khi rê chuột qua cuối trang. Việc này
// khiến .textLayer (dù overflow:hidden) vẫn được trình duyệt coi là "cuộn được" bên trong nó
// (scrollHeight > clientHeight). Nếu gọi thẳng el.scrollIntoView() trên 1 <mark> nằm trong đó,
// trình duyệt có thể tự cuộn luôn scrollTop của chính .textLayer để "canh giữa" — trong khi
// canvas (ảnh PDF) là phần tử anh em, KHÔNG nằm trong .textLayer nên không cuộn theo, làm lớp
// text bị lệch hẳn so với ảnh bên dưới (và lệch này còn tồn tại cho các thao tác bôi/chọn sau
// đó, tới khi trang được render lại). Nên tự tính toạ độ và chỉ cuộn khung ngoài (pe.scroll),
// đồng thời ép textLayer/highlightLayer về scrollTop 0 cho chắc.
function scrollMatchIntoView(slot, el) {
  const pe = paneEls(slot);
  const scroller = pe.scroll;
  if (scroller) {
    const elRect = el.getBoundingClientRect();
    const scRect = scroller.getBoundingClientRect();
    const elTopInScroller = (elRect.top - scRect.top) + scroller.scrollTop;
    const elCenterInScroller = elTopInScroller + elRect.height / 2;
    const target = elCenterInScroller - scroller.clientHeight / 2;
    scroller.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
  }
  if (pe.textLayer) pe.textLayer.scrollTop = 0;
  if (pe.highlightLayer) pe.highlightLayer.scrollTop = 0;
}

function updateSearchCount(slot) {
  const pane = state.panes[slot];
  const n = pane.search.matches.length;
  $(`#searchCount${slot}`).textContent = n ? `${pane.search.index + 1}/${n}` : "0/0";
}

function closeSearch(slot) {
  rebuildTextLayerOnly(slot); // xóa hết <mark> tìm kiếm, trả textLayer về sạch
  state.panes[slot].search = { query: "", matches: [], index: -1 };
  updateSearchCount(slot);
}

function resetSearch(slot) {
  const pane = state.panes[slot];
  pane.search = { query: "", matches: [], index: -1 };
  const countEl = document.getElementById(`searchCount${slot}`);
  if (countEl) countEl.textContent = "0/0";
}

// ---------- Đọc to văn bản (chọn đoạn thì đọc đoạn đó, không thì đọc cả trang) ----------
function detectSpeechLang(text) {
  // Có ký tự Hiragana/Katakana/Kanji -> đọc tiếng Nhật, không thì mặc định tiếng Anh
  return /[\u3040-\u30ff\u3400-\u9fff]/.test(text) ? "ja-JP" : "en-US";
}

function toggleSpeak(slot) {
  const btn = $(`#btnSpeak${slot}`);
  if (!("speechSynthesis" in window)) {
    alert("Trình duyệt này không hỗ trợ đọc văn bản (Web Speech API).");
    return;
  }
  if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
    window.speechSynthesis.cancel();
    btn.textContent = "🔊";
    return;
  }
  const pe = paneEls(slot);
  let text = "";
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.toString().trim() && pe.textLayer.contains(sel.anchorNode)) {
    text = sel.toString();
  } else {
    text = pe.textLayer.textContent || "";
  }
  text = text.trim();
  if (!text) { alert("Không có văn bản để đọc — mở 1 trang PDF trước đã."); return; }
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = detectSpeechLang(text);
  utter.rate = 0.95;
  utter.onend = () => { btn.textContent = "🔊"; };
  utter.onerror = () => { btn.textContent = "🔊"; };
  btn.textContent = "⏹";
  window.speechSynthesis.speak(utter);
}

// ---------- Chọn & mở PDF từ GitHub (thư mục cfg.pdfPrefix, có thể có thư mục con) ----------
function bindPdfPicker() {
  $("#btnClosePdfPick").addEventListener("click", closePdfPicker);
  $("#pdfPickOverlay").addEventListener("click", closePdfPicker);
  $("#btnPdfPickBack").addEventListener("click", () => {
    state.pdfBrowse.stack.pop();
    showPdfDir(state.pdfBrowse.stack[state.pdfBrowse.stack.length - 1] || "");
  });
}

function openPdfPicker() {
  state.pdfBrowse.stack = [""];
  $("#pdfPickOverlay").classList.remove("hidden");
  $("#pdfPickPanel").classList.remove("hidden");
  showPdfDir("");
}

function closePdfPicker() {
  $("#pdfPickOverlay").classList.add("hidden");
  $("#pdfPickPanel").classList.add("hidden");
}

// Duyệt thư mục PDF trên GitHub. Ở thư mục GỐC (relPath rỗng): gộp danh sách từ TẤT CẢ
// repo đã cấu hình (repo sách chính + các repo phụ trong "Các repo dữ liệu sách KHÁC"),
// nhớ lại luôn sách nào ở repo nào (dùng chung state.toc.bookRepoByName với phần Mục
// lục JSON — vì quy ước tên thư mục sách trong pdf/ và data/ phải khớp nhau). Từ thư
// mục con trở đi: chỉ cần dò đúng 1 lần xem sách đó (đoạn đầu relPath) thuộc repo nào,
// rồi duyệt tiếp bên trong đúng repo đó.
async function showPdfDir(relPath) {
  const listEl = $("#pdfPickList");
  const statusEl = $("#pdfPickStatus");
  const hintEl = $("#pdfPickHint");
  const backBtn = $("#btnPdfPickBack");
  listEl.innerHTML = "";
  statusEl.textContent = "Đang tải…";
  hintEl.textContent = relPath ? `Thư mục: ${relPath}` : "Đang ở thư mục gốc.";
  backBtn.classList.toggle("hidden", state.pdfBrowse.stack.length <= 1);

  const cfg = await Store.getConfig();
  if (!cfg || !cfg.owner || !cfg.repo || !cfg.token) {
    statusEl.textContent = 'Chưa cấu hình GitHub — mở "☁" ở góc trên để cấu hình trước.';
    return;
  }
  const pdfPrefix = cfg.pdfPrefix || "pdf";

  try {
    // dir/file name -> repoCfg đã tìm thấy nó, để biết đi sâu tiếp / mở file đúng chỗ.
    const repoByName = new Map();
    let dirs = [], files = [];

    if (!relPath) {
      // Gốc: hỏi hết các repo đã cấu hình, gộp kết quả lại.
      const repoCfgs = listAllBookRepoCfgs(cfg);
      const errors = [];
      for (const repoCfg of repoCfgs) {
        try {
          const items = await GH.listDir(repoCfg, GH.fullPath(repoCfg, pdfPrefix));
          items.filter((it) => it.type === "dir").forEach((d) => {
            if (!repoByName.has(d.name)) {
              repoByName.set(d.name, repoCfg);
              state.toc.bookRepoByName.set(d.name, repoCfg); // dùng chung với Mục lục JSON
              dirs.push(d);
            }
          });
          items.filter((it) => it.type === "file" && /\.pdf$/i.test(it.name)).forEach((f) => {
            if (!repoByName.has(f.name)) { repoByName.set(f.name, repoCfg); files.push(f); }
          });
        } catch (e) {
          errors.push(`${repoCfg.owner}/${repoCfg.repo}: ${e.message}`);
        }
      }
      if (errors.length) statusEl.textContent = `Lỗi 1 số repo: ${errors.join("; ")}`;
    } else {
      // Thư mục con: đoạn đầu relPath là tên sách -> dò đúng repo (đã biết thì dùng
      // luôn, chưa biết thì thử lần lượt từng repo, giống hệt cơ chế bên loadChapter).
      const topSegment = relPath.split("/")[0];
      let repoCfg = state.toc.bookRepoByName.get(topSegment);
      if (!repoCfg) {
        for (const c of listAllBookRepoCfgs(cfg)) {
          try {
            await GH.listDir(c, GH.fullPath(c, GH.joinPath(pdfPrefix, topSegment)));
            repoCfg = c;
            break;
          } catch (e) { /* thử repo kế tiếp */ }
        }
        repoCfg = repoCfg || GH.bookRepoCfg(cfg);
        state.toc.bookRepoByName.set(topSegment, repoCfg);
      }
      const fullRel = GH.joinPath(pdfPrefix, relPath);
      const queriedPath = GH.fullPath(repoCfg, fullRel);
      const items = await GH.listDir(repoCfg, queriedPath);
      dirs = items.filter((it) => it.type === "dir").sort((a, b) => a.name.localeCompare(b.name));
      files = items.filter((it) => it.type === "file" && /\.pdf$/i.test(it.name));
      dirs.forEach((d) => repoByName.set(d.name, repoCfg));
      files.forEach((f) => repoByName.set(f.name, repoCfg));
      if (!dirs.length && !files.length) {
        statusEl.textContent = `Không thấy PDF nào ở đường dẫn GitHub: "${queriedPath}" (repo ${repoCfg.owner}/${repoCfg.repo}, branch ${repoCfg.branch || "main"}). ` +
          `Nếu thư mục pdf/ có file thật mà vẫn báo trống, khả năng cao "Đường dẫn tới thư mục app" hoặc ` +
          `"Thư mục chứa file PDF" trong cấu hình GitHub (☁) đang sai — kiểm tra lại cho khớp cấu trúc thật trên GitHub.`;
        return;
      }
    }

    dirs.sort((a, b) => a.name.localeCompare(b.name));
    files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (!statusEl.textContent || statusEl.textContent === "Đang tải…") statusEl.textContent = "";
    if (!dirs.length && !files.length && !statusEl.textContent) {
      statusEl.textContent = "Không thấy sách/PDF nào.";
      return;
    }
    dirs.forEach((d) => {
      const btn = document.createElement("button");
      btn.className = "toc-item";
      btn.textContent = `📁 ${d.name}`;
      btn.addEventListener("click", () => {
        const next = relPath ? `${relPath}/${d.name}` : d.name;
        state.pdfBrowse.stack.push(next);
        showPdfDir(next);
      });
      listEl.appendChild(btn);
    });
    files.forEach((f) => {
      const repoCfg = repoByName.get(f.name);
      const btn = document.createElement("button");
      btn.className = "toc-item";
      btn.textContent = f.name;
      btn.addEventListener("click", async () => {
        const pdfPrefixNow = cfg.pdfPrefix || "pdf";
        const fullRel = GH.joinPath(pdfPrefixNow, relPath, f.name);
        statusEl.textContent = "Đang tải PDF…";
        try {
          await openPdfFromGithub(fullRel, f.name, repoCfg);
          closePdfPicker();
        } catch (e) {
          statusEl.textContent = `Lỗi mở file: ${e.message}`;
        }
      });
      listEl.appendChild(btn);
    });
  } catch (e) {
    statusEl.textContent = `Lỗi tải danh sách: ${e.message}`;
  }
}

// ================= PANE B — JSON (dịch + phân tích) =================

function blockIfEditing() {
  if (state.json.editing) {
    alert('Đang sửa nội dung — hãy bấm "Cập nhật" hoặc "Hủy" trước khi làm việc khác.');
    return true;
  }
  return false;
}

function bindJsonPane() {
  els.btnOpenToc.addEventListener("click", () => { if (!blockIfEditing()) openToc(); });
  $("#btnCloseToc").addEventListener("click", closeToc);
  els.tocOverlay.addEventListener("click", closeToc);
  $("#btnTocBack").addEventListener("click", showTocBooks);

  bindJsonModeMenu();

  bindJsonHlToolbar();

  els.btnJsonEdit.addEventListener("click", () => {
    if (!state.json.pages.length) return;
    if (state.json.editing) return;
    state.json.editing = true;
    renderJsonEditForm();
  });

  $("#paneB .pane-nav").querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => handleJsonNav(btn.dataset.act));
  });
}

function setJsonModeButton() {
  const btn = $("#btnModeCycle");
  if (!btn) return;
  const m = state.json.modes;
  btn.textContent = (m.length === JSON_MODE_KEYS.length ? "Tất cả" : m.map((k) => JSON_MODE_LABEL[k]).join(" + ")) + " ▾";
}

function bindJsonModeMenu() {
  const btn = $("#btnModeCycle");
  const menu = document.createElement("div");
  menu.id = "jsonModeMenu";
  menu.className = "json-mode-menu hidden";
  document.body.appendChild(menu);

  const renderMenu = () => {
    const allOn = state.json.modes.length === JSON_MODE_KEYS.length;
    menu.innerHTML =
      `<label class="jm-row jm-all"><input type="checkbox" data-k="all" ${allOn ? "checked" : ""}> Tất cả</label>` +
      JSON_MODE_KEYS.map((k) =>
        `<label class="jm-row"><input type="checkbox" data-k="${k}" ${hasMode(k) ? "checked" : ""}> ${JSON_MODE_LABEL[k]}</label>`
      ).join("");
  };

  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (blockIfEditing()) return;
    if (!menu.classList.contains("hidden")) { menu.classList.add("hidden"); return; }
    renderMenu();
    const r = btn.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 190)) + "px";
    menu.style.top = (r.bottom + 4) + "px";
    menu.classList.remove("hidden");
  });

  menu.addEventListener("click", (e) => e.stopPropagation());
  menu.addEventListener("change", (e) => {
    const k = e.target.dataset.k;
    let next;
    if (k === "all") {
      next = e.target.checked ? JSON_MODE_KEYS.slice() : ["summary"];
    } else {
      next = JSON_MODE_KEYS.filter((x) => (x === k ? e.target.checked : hasMode(x)));
    }
    if (!next.length) { renderMenu(); return; } // không cho bỏ tích ô cuối cùng
    state.json.modes = next;
    renderMenu();
    setJsonModeButton();
    renderJsonPage();
    persistJsonUiState();
  });
  document.addEventListener("click", () => menu.classList.add("hidden"));
}

function handleJsonNav(act) {
  if (state.json.editing) return;
  const j = state.json;
  if (!j.pages.length) return;
  if (act === "prev" && j.pageIdx > 0) { j.pageIdx--; renderJsonPage(); persistJsonUiState(); }
  if (act === "next" && j.pageIdx < j.pages.length - 1) { j.pageIdx++; renderJsonPage(); persistJsonUiState(); }
}

// Bàn phím ← / → (dùng trên PC/Edge — không vuốt trái phải được như trên điện thoại):
// chuyển trang ĐỒNG THỜI cả PDF (pane A) lẫn JSON (pane B), y hệt hiệu ứng vuốt trái/phải
// trên Safari/điện thoại. Chỉ gọi lại 2 hàm điều hướng đã có sẵn, không đổi logic của
// từng bên; bên nào đang trống/hết trang thì hàm gốc tự bỏ qua, không lỗi gì.
function bindKeyboardPageNav() {
  document.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return; // không đụng tổ hợp phím khác
    const el = document.activeElement;
    const tag = el && el.tagName;
    // Đang gõ chữ ở đâu đó (ô tìm kiếm, ô sửa nội dung, ô nhập tên sách...) thì để phím
    // mũi tên làm đúng việc của nó (di chuyển con trỏ chữ) — không cướp qua chuyển trang.
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (el && el.isContentEditable)) return;
    if (state.json.editing) return; // đang sửa nội dung trang thì thôi, khỏi chuyển lung tung
    e.preventDefault();
    const act = e.key === "ArrowLeft" ? "prev" : "next";
    handlePaneNav("A", act);
    handleJsonNav(act);
  });
}

// ---- Mục lục (chọn book -> chapter) ----

// Gộp repo sách chính (bookRepoCfg) + các repo phụ khai trong "Các repo dữ liệu sách
// KHÁC" (mỗi dòng "username/tên-repo", có thể thêm "@branch") thành 1 danh sách cfg để
// quét lần lượt — dùng chung branch/token/booksPath/pdfPrefix của repo chính cho các
// repo phụ, trừ khi dòng đó tự khai branch riêng. Y hệt cơ chế bên dictionary-app.
function listAllBookRepoCfgs(cfg) {
  const mainBcfg = GH.bookRepoCfg(cfg);
  const extraLines = (cfg.extraBookRepos || "").split("\n").map((s) => s.trim()).filter(Boolean);
  const extraCfgs = extraLines.map((line) => {
    let ownerRepo = line;
    let branch = mainBcfg.branch;
    const atIdx = line.indexOf("@");
    if (atIdx !== -1) {
      ownerRepo = line.slice(0, atIdx).trim();
      branch = line.slice(atIdx + 1).trim() || branch;
    }
    const slashIdx = ownerRepo.indexOf("/");
    const owner = slashIdx !== -1 ? ownerRepo.slice(0, slashIdx).trim() : mainBcfg.owner;
    const repo = (slashIdx !== -1 ? ownerRepo.slice(slashIdx + 1) : ownerRepo).trim();
    return { ...mainBcfg, owner, repo, branch };
  }).filter((r) => r.repo);
  return [mainBcfg, ...extraCfgs];
}

async function openToc() {
  els.tocOverlay.classList.remove("hidden");
  els.tocPanel.classList.remove("hidden");
  await showTocBooks();
}
function closeToc() {
  els.tocOverlay.classList.add("hidden");
  els.tocPanel.classList.add("hidden");
}

async function showTocBooks() {
  els.tocChapterWrap.classList.add("hidden");
  els.tocHint.textContent = "Chọn sách (thư mục trong data/ trên GitHub):";
  els.tocBookList.classList.remove("hidden");
  els.tocBookList.innerHTML = "";
  els.tocStatus.textContent = "Đang tải danh sách sách…";

  const cfg = await Store.getConfig();
  if (!cfg || !cfg.owner || !cfg.repo || !cfg.token) {
    els.tocStatus.textContent = 'Chưa cấu hình GitHub — mở "☁" ở góc trên để cấu hình trước.';
    return;
  }
  const booksPath = cfg.booksPath || "data";
  const repoCfgs = listAllBookRepoCfgs(cfg);
  // book name -> repoCfg — nhớ lại để lúc chọn chương/tải chương biết đúng đang ở repo
  // nào (sách trùng tên giữa 2 repo thì repo liệt kê trước thắng, coi là hiếm gặp).
  state.toc.bookRepoByName = new Map();
  const errors = [];
  let dirs = [];
  for (const repoCfg of repoCfgs) {
    try {
      const items = await GH.listDir(repoCfg, GH.fullPath(repoCfg, booksPath));
      items.filter((it) => it.type === "dir").forEach((d) => {
        if (!state.toc.bookRepoByName.has(d.name)) {
          state.toc.bookRepoByName.set(d.name, repoCfg);
          dirs.push(d);
        }
      });
    } catch (e) {
      errors.push(`${repoCfg.owner}/${repoCfg.repo}: ${e.message}`);
    }
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name));
  els.tocStatus.textContent = errors.length ? `Lỗi 1 số repo: ${errors.join("; ")}` : "";
  if (!dirs.length) {
    els.tocStatus.textContent = errors.length
      ? els.tocStatus.textContent
      : "Chưa có sách nào trong data/. Dùng nút ⇪ để nhập & đẩy dữ liệu lên.";
    return;
  }
  dirs.forEach((d) => {
    const btn = document.createElement("button");
    btn.className = "toc-item";
    btn.textContent = d.name;
    btn.addEventListener("click", () => showTocChapters(d.name));
    els.tocBookList.appendChild(btn);
  });
}

async function showTocChapters(book) {
  state.tocBook = book;
  els.tocBookList.classList.add("hidden");
  els.tocChapterWrap.classList.remove("hidden");
  els.tocChapterList.innerHTML = "";
  els.tocStatus.textContent = "Đang tải danh sách chương…";

  const cfg = await Store.getConfig();
  const repoCfg = state.toc.bookRepoByName.get(book) || GH.bookRepoCfg(cfg);
  try {
    const booksPath = cfg.booksPath || "data";
    const items = await GH.listDir(repoCfg, GH.fullPath(repoCfg, GH.joinPath(booksPath, book)));
    const files = items
      .filter((it) => it.type === "file" && /\.json$/i.test(it.name))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    els.tocStatus.textContent = "";
    if (!files.length) {
      els.tocStatus.textContent = "Sách này chưa có chương nào.";
      return;
    }
    files.forEach((f) => {
      const chapterId = f.name.replace(/\.json$/i, "");
      const btn = document.createElement("button");
      btn.className = "toc-item";
      btn.textContent = chapterId;
      btn.addEventListener("click", () => {
        closeToc();
        loadChapter(book, chapterId, 0, repoCfg);
      });
      els.tocChapterList.appendChild(btn);
    });
  } catch (e) {
    els.tocStatus.textContent = `Lỗi tải danh sách chương: ${e.message}`;
  }
}


// ---- Tải & hiển thị 1 chương ----
// Cache-first + âm thầm làm mới: nếu chương này đã từng mở, hiện NGAY bản lưu trên máy
// (0 độ trễ), rồi mới âm thầm kiểm tra bản mới nhất trên GitHub — có gì khác mới cập nhật
// lại. Nhờ vậy repo dữ liệu Private (vốn tải chậm hơn public vì GitHub không cache CDN
// được cho request có xác thực) không còn làm cảm giác "load chậm" mỗi lần mở lại 1
// chương/trang đã từng đọc.
async function applyChapterData(book, chapter, data, pageIdx, opts) {
  const pages = data.pages.slice().sort((a, b) => (Number(a.page) || 0) - (Number(b.page) || 0));
  state.json.book = book;
  state.json.chapter = chapter;
  state.json.raw = data;
  state.json.pages = pages;
  state.json.pageIdx = Math.min(Math.max(0, pageIdx || 0), pages.length - 1);
  state.json.activeField = null;
  state.json.activeRange = null;

  if (!opts || opts.loadMarks !== false) {
    await loadJsonMarksForBook(book).catch((e) => console.warn("Tải mark lỗi:", e));
  }

  els.emptyB.classList.add("hidden");
  renderJsonPage();
  persistJsonUiState();
}

// ---- Mở file JSON LOCAL (từ máy, giống mở PDF local bên trái) ----
// Dùng "sách" giả "(local)" + chương = tên file. Chỉ lưu trong IndexedDB của trình duyệt
// (không đụng GitHub: không tải, không đẩy, không ghi mark.json).
const LOCAL_BOOK = "(local)";
function isLocalBook(book) { return book === LOCAL_BOOK; }

async function loadLocalChapter(chapter, pageIdx) {
  state.json.editing = false;
  state.json.book = LOCAL_BOOK;
  state.json.chapter = chapter;
  els.paneBTitle.textContent = `📂 ${chapter}`;
  const data = await Store.getChapter(LOCAL_BOOK, chapter).catch(() => null);
  if (!data || !Array.isArray(data.pages) || !data.pages.length) {
    els.jsonContent.innerHTML = "";
    els.emptyB.textContent = "Không tìm thấy file JSON local này trong bộ nhớ trình duyệt — hãy mở lại bằng nút JSON 📂.";
    els.emptyB.classList.remove("hidden");
    els.pageIndB.textContent = "–";
    return;
  }
  await applyChapterData(LOCAL_BOOK, chapter, data, pageIdx);
}

async function openLocalJsonFile(file) {
  try {
    const text = await file.text();
    const data = JSON.parse(text.replace(/^﻿/, ""));
    if (!data || !Array.isArray(data.pages) || !data.pages.length) {
      alert('File JSON không đúng định dạng: cần có mảng "pages" (không rỗng).');
      return;
    }
    const name = file.name.replace(/\.json$/i, "");
    await Store.saveChapter(LOCAL_BOOK, name, data);
    await loadChapter(LOCAL_BOOK, name, 0);
  } catch (e) {
    alert(`Không đọc được file JSON: ${e.message}`);
  }
}

function bindLocalJsonOpen() {
  const btn = $("#btnOpenJsonLocal");
  const input = $("#fileJsonLocal");
  if (!btn || !input) return;
  btn.addEventListener("click", () => { if (!blockIfEditing()) input.click(); });
  input.addEventListener("change", async () => {
    const f = input.files && input.files[0];
    input.value = ""; // để chọn lại đúng file đó lần nữa vẫn bắn "change"
    if (f) await openLocalJsonFile(f);
  });
}

async function loadChapter(book, chapter, pageIdx, repoCfg) {
  if (isLocalBook(book)) return loadLocalChapter(chapter, pageIdx);
  state.json.editing = false;
  // Gán ngay từ đầu (kể cả khi CHƯA có cache) — để lát nữa, lúc bản mới từ GitHub tải
  // xong, so sánh "người dùng có còn đang đứng ở đúng chương này không" mới đúng. Trước
  // đây chỉ gán trong applyChapterData (chạy sau khi có cache) nên lần mở 1 file mới
  // (chưa có cache) bị so sánh lệch, âm thầm huỷ không hiển thị — phải mở lại lần 2
  // (lúc đó đã có cache từ lần 1) mới thấy.
  state.json.book = book;
  state.json.chapter = chapter;
  els.paneBTitle.textContent = `${book} / ${chapter}`;

  // 1) Cache-first: có bản đã lưu trên máy thì hiện ngay lập tức, khỏi chờ mạng.
  const cached = await Store.getChapter(book, chapter).catch(() => null);
  const hasCache = !!(cached && Array.isArray(cached.pages) && cached.pages.length);
  if (hasCache) {
    await applyChapterData(book, chapter, cached, pageIdx);
  } else {
    els.jsonContent.innerHTML = "";
    els.emptyB.textContent = "Đang tải…";
    els.emptyB.classList.remove("hidden");
  }

  // 2) Âm thầm kiểm tra bản mới nhất trên GitHub, có gì khác mới cập nhật lại UI.
  const cfg = await Store.getConfig();
  if (!cfg || !cfg.owner || !cfg.repo || !cfg.token) {
    if (!hasCache) {
      els.emptyB.textContent = 'Chưa cấu hình GitHub — mở "☁" ở góc trên để cấu hình trước.';
      els.pageIndB.textContent = "–";
    }
    return;
  }
  // Sách chia nhiều repo: ưu tiên repo được truyền vào (từ showTocChapters) > repo đã
  // nhớ từ lần trước cho đúng sách này > nếu chưa biết gì cả (vd đang khôi phục chương
  // đọc dở lúc mới mở app, chưa từng mở Mục lục trong phiên này) thì THỬ LẦN LƯỢT từng
  // repo đã cấu hình cho tới khi tìm thấy đúng file.
  const known = repoCfg || state.toc.bookRepoByName.get(book);
  const candidates = known ? [known] : listAllBookRepoCfgs(cfg);
  const booksPath = cfg.booksPath || "data";
  let fresh = null, usedRepoCfg = null, lastErr = null;
  try {
    for (const bcfg of candidates) {
      try {
        const res = await GH.getJSONObject(bcfg, GH.joinPath(booksPath, book, `${chapter}.json`));
        if (res && res.data && Array.isArray(res.data.pages) && res.data.pages.length) {
          fresh = res.data;
          usedRepoCfg = bcfg;
          break;
        }
      } catch (e) {
        lastErr = e; // thử repo kế tiếp
      }
    }
    if (fresh) {
      state.toc.bookRepoByName.set(book, usedRepoCfg); // nhớ lại, lần sau khỏi phải dò lại
      Store.saveChapter(book, chapter, fresh).catch(() => {});
      // Người dùng có thể đã lật sang chương khác / đang sửa trong lúc chờ mạng -> bỏ qua.
      if (state.json.book === book && state.json.chapter === chapter && !state.json.editing) {
        const isDifferent = !hasCache || JSON.stringify(fresh) !== JSON.stringify(cached);
        if (isDifferent) {
          const keepIdx = hasCache ? state.json.pageIdx : pageIdx;
          await applyChapterData(book, chapter, fresh, keepIdx, { loadMarks: !hasCache });
        }
      }
    } else if (!hasCache) {
      els.emptyB.textContent = lastErr
        ? `Lỗi tải từ GitHub: ${lastErr.message}`
        : "Không đọc được dữ liệu chương này (chưa có trên GitHub hoặc chưa cache trên máy).";
      els.pageIndB.textContent = "–";
    }
  } catch (e) {
    if (!hasCache) {
      els.emptyB.textContent = `Lỗi tải từ GitHub: ${e.message}`;
      els.pageIndB.textContent = "–";
    }
    // Đã có bản cache hiện sẵn trên màn hình rồi thì thôi, khỏi làm phiền bằng lỗi mạng.
  }
}

function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const ANALYSIS_LABEL = {
  grammar: "Ngữ pháp",
  vocab: "Từ vựng",
  idiom: "Thành ngữ",
  slang: "Slang",
  collocation: "Collocation",
  phrase: "Cụm từ",
};

function renderAnalysisList(items, cls) {
  if (!items || !items.length) return "";
  return items.map((it) => {
    const rawType = it.type || (cls === "grammar" ? "grammar" : "");
    const type = it.type ? (ANALYSIS_LABEL[it.type] || it.type) : (cls === "grammar" ? ANALYSIS_LABEL.grammar : "");
    return `<div class="an-item ${cls}">
      ${type ? `<span class="an-type" data-type="${escapeHtml(rawType)}">${escapeHtml(type)}</span>` : ""}
      <span class="an-phrase">${mdInline(it.phrase)}</span>
      ${it.explain ? `<div class="an-explain">${markdownToHtml(it.explain)}</div>` : ""}
    </div>`;
  }).join("");
}

// Bài tập (trường "exercises" là 1 chuỗi, mỗi câu 1 khối cách nhau dòng trống):
//   Câu 1: <đáp án> / Câu hoàn chỉnh: ... / Dịch: ... / Giải thích: ...
// Dòng không có nhãn nối tiếp vào trường đang viết dở. Khối không nhận ra nhãn nào -> hiện nguyên văn.
function parseExerciseBlock(block) {
  const item = { head: "", answer: "", sentence: "", translation: "", explain: "" };
  let cur = null, recognized = false;
  block.split(/\r?\n/).forEach((raw) => {
    const line = raw.trim();
    if (!line) return;
    let m;
    if ((m = line.match(/^Câu hoàn chỉnh\s*[:：]\s*(.*)$/i))) { cur = "sentence"; item.sentence = m[1]; recognized = true; }
    else if ((m = line.match(/^Dịch\s*[:：]\s*(.*)$/i))) { cur = "translation"; item.translation = m[1]; recognized = true; }
    else if ((m = line.match(/^Giải thích\s*[:：]\s*(.*)$/i))) { cur = "explain"; item.explain = m[1]; recognized = true; }
    else if ((m = line.match(/^(Câu\s*[^:：]*?)\s*[:：]\s*(.*)$/i))) { cur = "answer"; item.head = m[1]; item.answer = m[2]; recognized = true; }
    else if (cur) item[cur] += "\n" + line;
    else item.answer += (item.answer ? "\n" : "") + line;
  });
  return recognized ? item : { raw: block.trim() };
}

function renderExercises(text) {
  const blocks = String(text).split(/\r?\n\s*\r?\n/).map((b) => b.trim()).filter(Boolean);
  return blocks.map((b) => {
    const it = parseExerciseBlock(b);
    if (it.raw !== undefined) return `<div class="an-item ex-item"><div class="ex-line">${escapeHtml(it.raw)}</div></div>`;
    return `<div class="an-item ex-item">
      <div class="ex-head"><span class="an-type">${escapeHtml(it.head || "Câu")}</span><span class="ex-answer">${escapeHtml(it.answer)}</span></div>
      ${it.sentence ? `<div class="ex-sentence">${escapeHtml(it.sentence)}</div>` : ""}
      ${it.translation ? `<div class="ex-translation">${escapeHtml(it.translation)}</div>` : ""}
      ${it.explain ? `<div class="an-explain">${escapeHtml(it.explain)}</div>` : ""}
    </div>`;
  }).join("");
}

function renderJsonPage() {
  const j = state.json;
  const page = j.pages[j.pageIdx];
  if (!page) return;
  els.pageIndB.textContent = `${j.pageIdx + 1}/${j.pages.length} (tr.${page.page ?? "?"})`;

  let html = "";
  if (hasMode("summary")) {
    const hasSummary = page.summary && page.summary.trim();
    html += `<div class="json-section">
      <div class="json-section-title">Tóm tắt</div>
      <div class="translation-text summary-text" data-field="summary">${hasSummary ? "" : "(chưa có tóm tắt)"}</div>
    </div>`;
  }
  if (hasMode("translation")) {
    const hasTranslation = page.translation && page.translation.trim();
    html += `<div class="json-section">
      <div class="json-section-title">Bản dịch</div>
      <div class="translation-text" data-field="translation">${hasTranslation ? "" : "(chưa có bản dịch)"}</div>
    </div>`;
  }
  if (hasMode("analysis")) {
    const grammarHtml = renderAnalysisList(page.grammar, "grammar");
    const analysisHtml = renderAnalysisList(page.analysis, "analysis");
    html += `<div class="json-section">
      <div class="json-section-title">Ngữ pháp</div>
      ${grammarHtml || '<div class="an-empty">(không có)</div>'}
    </div>
    <div class="json-section">
      <div class="json-section-title">Từ vựng / Slang / Idiom / Collocation / Cụm từ</div>
      ${analysisHtml || '<div class="an-empty">(không có)</div>'}
    </div>`;
  }
  // Bài tập: JSON cũ không có trường "exercises" -> ở chế độ "Tất cả" ẩn hẳn mục này (không để
  // mục trống), còn khi chủ động chọn "Bài tập" thì báo rõ trang này không có bài tập.
  const hasExercises = !!(page.exercises && String(page.exercises).trim());
  if (hasMode("exercises")) {
    html += `<div class="json-section">
      <div class="json-section-title">Bài tập</div>
      ${hasExercises ? renderExercises(page.exercises) : '<div class="an-empty">(trang này không có bài tập)</div>'}
    </div>`;
  }
  els.jsonContent.innerHTML = html;
  // Điền nội dung Tóm tắt/Bản dịch qua renderFieldWithMarks (dựng markdown thật + đè
  // highlight/gạch chân theo khớp text lên trên) — phải làm SAU khi els.jsonContent.innerHTML
  // đã gán, vì cần thao tác trực tiếp trên DOM thật (Range), không thể ghép chuỗi HTML.
  if (page.summary && page.summary.trim()) {
    const el = els.jsonContent.querySelector('.translation-text[data-field="summary"]');
    if (el) renderFieldWithMarks(el, page.summary, getJsonMarksFor(j.chapter, page.page, "summary", page.summary));
  }
  if (page.translation && page.translation.trim()) {
    const el = els.jsonContent.querySelector('.translation-text[data-field="translation"]');
    if (el) renderFieldWithMarks(el, page.translation, getJsonMarksFor(j.chapter, page.page, "translation", page.translation));
  }
  bindJsonMarkClicks();
  $("#scrollB").scrollTop = 0;
  updateAudioBar(page);
  if (state.jsonMarksNeedPersist) {
    state.jsonMarksNeedPersist = false;
    persistJsonMarks(j.book).catch((e) => console.warn("Lưu mark (đã dịch từ kiểu cũ) lỗi:", e));
  }
}

// ---- Audio theo trang (audio/<book>/<file> trên repo dữ liệu sách, tuỳ chọn) ----
// page.audio = tên file (vd "p12.mp3"), do cột "audio" trong Excel sinh ra. Trang không
// có audio thì bỏ trống -> thanh audio tự ẩn, không ảnh hưởng gì tới sách cũ chưa có audio.

function updateAudioBar(page) {
  const j = state.json;
  const filename = (page.audio || "").trim();
  const audioEl = els.jsonAudioEl;
  if (!filename || isLocalBook(j.book)) { // file local: không có audio trên GitHub để nạp
    audioEl.pause();
    audioEl.removeAttribute("src");
    audioEl.load();
    state.jsonAudio.currentKey = null;
    els.audioBar.hidden = true;
    return;
  }
  els.audioBar.hidden = false;
  const key = `${j.book}/${j.chapter}/${filename}`;
  if (state.jsonAudio.currentKey === key) return; // đã đúng file rồi, khỏi nạp lại
  state.jsonAudio.currentKey = key;
  audioEl.pause();
  audioEl.playbackRate = state.jsonAudio.rate;
  audioEl.loop = state.jsonAudio.repeat; // giữ đúng trạng thái lặp đã chọn khi sang trang khác
  const cached = state.jsonAudio.cache.get(key);
  if (cached) {
    audioEl.src = cached;
    return;
  }
  audioEl.removeAttribute("src");
  audioEl.load();
  loadAudioBlob(j.book, filename, key);
}

async function loadAudioBlob(book, filename, key) {
  const cfg = await Store.getConfig();
  if (!cfg || !cfg.owner || !cfg.repo || !cfg.token) return;
  try {
    const bcfg = state.toc.bookRepoByName.get(book) || GH.bookRepoCfg(cfg);
    const relPath = GH.joinPath("audio", book, filename);
    const file = await GH.getBinaryFile(bcfg, GH.fullPath(bcfg, relPath));
    if (!file) return; // file audio chưa tồn tại trên GitHub, im lặng bỏ qua
    const ext = (filename.match(/\.([a-z0-9]+)$/i) || [, "mp3"])[1].toLowerCase();
    const mime = { mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", wav: "audio/wav" }[ext] || "audio/mpeg";
    const url = URL.createObjectURL(new Blob([file.bytes], { type: mime }));
    state.jsonAudio.cache.set(key, url);
    // Chỉ gán vào thẻ <audio> nếu người dùng chưa lật sang trang khác trong lúc chờ tải
    if (state.jsonAudio.currentKey === key) {
      els.jsonAudioEl.src = url;
    }
  } catch (e) {
    console.error("Lỗi tải audio:", e);
  }
}

function bindAudioControls() {
  const audioEl = els.jsonAudioEl;
  els.btnAudioBack5.addEventListener("click", () => { audioEl.currentTime = Math.max(0, audioEl.currentTime - 5); });
  els.btnAudioFwd5.addEventListener("click", () => { audioEl.currentTime = Math.min(audioEl.duration || Infinity, audioEl.currentTime + 5); });
  els.btnAudioSpeed.addEventListener("click", () => {
    const i = AUDIO_RATE_CYCLE.indexOf(state.jsonAudio.rate);
    state.jsonAudio.rate = AUDIO_RATE_CYCLE[(i + 1) % AUDIO_RATE_CYCLE.length];
    audioEl.playbackRate = state.jsonAudio.rate;
    els.btnAudioSpeed.textContent = `${state.jsonAudio.rate}x`;
  });
  els.btnAudioAutoNext.addEventListener("click", () => {
    state.jsonAudio.autoNext = !state.jsonAudio.autoNext;
    els.btnAudioAutoNext.classList.toggle("active", state.jsonAudio.autoNext);
  });
  els.btnAudioRepeat.addEventListener("click", () => {
    state.jsonAudio.repeat = !state.jsonAudio.repeat;
    audioEl.loop = state.jsonAudio.repeat; // dùng thuộc tính loop có sẵn của <audio>, trình
    // duyệt tự lặp lại mượt, không cần tự bắt sự kiện "ended" rồi tua lại bằng tay.
    els.btnAudioRepeat.classList.toggle("active", state.jsonAudio.repeat);
  });
  audioEl.addEventListener("ended", () => {
    if (!state.jsonAudio.autoNext) return;
    const j = state.json;
    if (j.pageIdx < j.pages.length - 1) {
      j.pageIdx++;
      renderJsonPage();
      persistJsonUiState();
      // Trình duyệt thường vẫn cho phát tiếp không cần thao tác mới của người dùng
      // vì đã có 1 lần bấm Play/tương tác trước đó trong audio này.
      setTimeout(() => { els.jsonAudioEl.play().catch(() => {}); }, 150);
    }
  });
}

// ---- Highlight/gạch chân trong Tóm tắt & Bản dịch (không áp dụng cho Phân tích) ----
// Lưu theo book (data/<book>/mark.json trên GitHub), dùng chung cho mọi chương của sách đó.

function getJsonMarksFor(chapter, pageNum, field, rawText) {
  const list = state.jsonMarksByBook[state.json.book] || [];
  const found = list.filter((m) => m.chapter === chapter && m.page === pageNum && m.field === field);
  // Dịch mark KIỂU CŨ (start/end tính theo ký tự trong text gốc, từ trước khi hỗ trợ
  // markdown đầy đủ) sang kiểu mới (text + lần xuất hiện thứ mấy) — làm lười ngay lúc
  // trang này được mở (khi đó mới có rawText trong tay), 1 lần duy nhất cho mỗi mark cũ.
  let migrated = false;
  found.forEach((m) => {
    if (m.text === undefined && typeof m.start === "number" && rawText) {
      const text = rawText.slice(m.start, m.end != null ? m.end : m.start);
      if (text && text.trim()) {
        m.text = text;
        m.occurrenceIndex = countOccurrencesBefore(rawText, text, m.start);
        delete m.start;
        delete m.end;
        migrated = true;
      }
    }
  });
  if (migrated) state.jsonMarksNeedPersist = true;
  return found;
}

// Dựng lại HTML từ text gốc + danh sách mark (start/end tính theo ký tự trong text gốc),
// escape HTML đúng từng đoạn để không bị lỗi hiển thị hay lọt thẻ script.
// ============================================================================
// Markdown -> HTML (dùng cho Tóm tắt/Bản dịch/Phân tích/Ngữ pháp) + highlight/gạch
// chân theo KHỚP TEXT (không theo vị trí ký tự nữa — xem giải thích ở applyJsonMark).
// ============================================================================

// In đậm/in nghiêng/<br> literal — dùng trong 1 dòng/1 ô bảng. LUÔN nhận text CHƯA escape,
// tự escape bên trong (an toàn với < > & thật trong nội dung).
function mdInline(text) {
  return escapeHtml(text)
    .replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_\n]+?)__/g, "<strong>$1</strong>")
    .replace(/\*([^*\n]+?)\*/g, "<em>$1</em>")
    .replace(/_([^_\n]+?)_/g, "<em>$1</em>")
    .replace(/&lt;br\s*\/?&gt;/gi, "<br>");
}

function isMdTableSep(line) {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line || "");
}

function parseMdTableRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim());
}

// Parser markdown gọn (không dùng thư viện ngoài, giữ app tự chứa hoàn toàn): hỗ trợ
// bảng GFM, danh sách, heading, in đậm/nghiêng, <br>. Đủ cho nội dung Gemini hay sinh ra
// khi OCR/dịch sách — không nhằm thay thế 1 parser markdown đầy đủ chuẩn CommonMark.
function markdownToHtml(rawText) {
  const lines = String(rawText == null ? "" : rawText).split("\n");
  let html = "";
  let i = 0;
  let inList = null;
  const closeList = () => { if (inList) { html += `</${inList}>`; inList = null; } };

  while (i < lines.length) {
    const line = lines[i];

    if (line.includes("|") && isMdTableSep(lines[i + 1])) {
      closeList();
      const head = parseMdTableRow(line);
      html += `<table class="md-table"><thead><tr>${head.map((c) => `<th>${mdInline(c)}</th>`).join("")}</tr></thead><tbody>`;
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        html += `<tr>${parseMdTableRow(lines[i]).map((c) => `<td>${mdInline(c)}</td>`).join("")}</tr>`;
        i++;
      }
      html += "</tbody></table>";
      continue;
    }

    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      closeList();
      html += `<h${h[1].length} class="md-heading">${mdInline(h[2])}</h${h[1].length}>`;
      i++;
      continue;
    }

    const ul = /^\s*[-*+]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      const tag = ul ? "ul" : "ol";
      if (inList !== tag) { closeList(); html += `<${tag} class="md-list">`; inList = tag; }
      html += `<li>${mdInline((ul || ol)[1])}</li>`;
      i++;
      continue;
    }
    closeList();

    html += mdInline(line);
    if (i < lines.length - 1) html += "\n";
    i++;
  }
  closeList();
  return html;
}

// Tìm Range ứng với lần xuất hiện thứ "occurrenceIndex" (đếm từ 0, không chồng lấn) của
// "text" trong nội dung ĐANG HIỂN THỊ của container — không quan tâm text đó nằm trong
// đoạn văn thường hay trong 1 ô bảng, vì duyệt theo text node thực tế trên DOM.
function findRangeForOccurrence(container, text, occurrenceIndex) {
  if (!text) return null;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let full = "";
  let n;
  while ((n = walker.nextNode())) {
    nodes.push({ node: n, start: full.length });
    full += n.nodeValue;
  }
  let fromIndex = 0, foundAt = -1;
  for (let k = 0; k <= occurrenceIndex; k++) {
    foundAt = full.indexOf(text, fromIndex);
    if (foundAt === -1) return null;
    fromIndex = foundAt + text.length;
  }
  const endAt = foundAt + text.length;
  const locate = (pos) => {
    for (const { node, start } of nodes) {
      if (pos <= start + node.nodeValue.length) return { node, offset: pos - start };
    }
    const last = nodes[nodes.length - 1];
    return { node: last.node, offset: last.node.nodeValue.length };
  };
  const s = locate(foundAt), e = locate(endAt);
  const range = document.createRange();
  range.setStart(s.node, s.offset);
  range.setEnd(e.node, e.offset);
  return range;
}

// Đếm "text" xuất hiện bao nhiêu lần (không chồng lấn) TRƯỚC vị trí "beforePos" trong
// "fullText" — dùng cả khi tạo mark mới (đếm trên text đang hiển thị) lẫn khi dịch mark
// cũ (đếm trên text thô cũ), miễn 2 đầu dùng cùng 1 fullText nhất quán.
function countOccurrencesBefore(fullText, text, beforePos) {
  let pos = 0, count = 0, found;
  while ((found = fullText.indexOf(text, pos)) !== -1 && found < beforePos) {
    count++;
    pos = found + text.length;
  }
  return count;
}

// Vẽ nội dung markdown + đè highlight/gạch chân lên container (dùng cho Tóm tắt/Bản dịch).
function renderFieldWithMarks(containerEl, rawText, marks) {
  containerEl.innerHTML = markdownToHtml(rawText);
  (marks || []).forEach((m) => {
    if (!m.text) return; // mark rỗng/lỗi, bỏ qua
    const range = findRangeForOccurrence(containerEl, m.text, m.occurrenceIndex || 0);
    if (!range) { console.warn("Không tìm được vị trí cho mark:", m.id, m.text); return; }
    wrapRangeNodes(range, () => {
      const el = document.createElement(m.type === "highlight" ? "mark" : "span");
      el.className = m.type === "highlight" ? "hl" : "ul";
      el.style.setProperty(m.type === "highlight" ? "--hl-color" : "--ul-color", m.color || "");
      el.dataset.markId = m.id;
      return el;
    });
  });
}

function bindJsonMarkClicks() {
  els.jsonContent.querySelectorAll("mark.hl[data-mark-id], span.ul[data-mark-id]").forEach((el) => {
    el.title = "Chạm để xóa đánh dấu này";
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      deleteJsonMark(el.dataset.markId);
    });
  });
}

async function deleteJsonMark(id) {
  if (!confirm("Xóa đánh dấu này?")) return;
  const book = state.json.book;
  const list = state.jsonMarksByBook[book] || [];
  state.jsonMarksByBook[book] = list.filter((m) => m.id !== id);
  renderJsonPage();
  await persistJsonMarks(book).catch((e) => console.warn("Xóa mark lỗi:", e));
}

function getPlainTextOffsetsInContainer(container, range) {
  const preRange = document.createRange();
  preRange.selectNodeContents(container);
  preRange.setEnd(range.startContainer, range.startOffset);
  const start = preRange.toString().length;
  const end = start + range.toString().length;
  return { start, end };
}

function bindJsonHlToolbar() {
  $("#btnJsonHighlight").addEventListener("click", () => applyJsonMark("highlight"));
  $("#btnJsonUnderline").addEventListener("click", () => applyJsonMark("underline"));
  // 1 nút màu duy nhất (input type=color) mở bảng màu đầy đủ của hệ điều hành/trình duyệt,
  // chọn được bất kỳ màu nào — thay cho 4 ô màu dựng sẵn trước đây. Màu này dùng chung cho cả
  // highlight/gạch chân bên cột JSON LẪN màu chữ của text tự do đặt lên PDF (state.jsonHlColor).
  const colorInput = $("#jsonColorInput");
  if (colorInput) {
    colorInput.value = state.jsonHlColor || "#F7E27A";
    colorInput.addEventListener("input", () => { state.jsonHlColor = colorInput.value; });
  }
}

async function applyJsonMark(mode) {
  const j = state.json;
  const range = j.activeRange;
  const field = j.activeField;
  if (!range || !field) {
    alert("Bôi đen 1 đoạn trong Tóm tắt hoặc Bản dịch trước, rồi bấm Highlight/Gạch chân.");
    return;
  }
  const page = j.pages[j.pageIdx];
  if (!page) return;
  const containerEl = els.jsonContent.querySelector(`.translation-text[data-field="${field}"]`);
  if (!containerEl) return;

  // Lưu highlight/gạch chân theo KHỚP TEXT (đoạn text + lần xuất hiện thứ mấy), không
  // theo vị trí ký tự nữa — vì vị trí ký tự sẽ lệch ngay khi nội dung có markdown/bảng
  // (thẻ HTML không tính vào text hiển thị). Khớp text thì dù nằm trong đoạn văn thường
  // hay trong 1 ô bảng đều tìm lại đúng chỗ được, không phụ thuộc cấu trúc HTML.
  const text = range.toString();
  if (!text.trim()) return;
  const { start } = getPlainTextOffsetsInContainer(containerEl, range);
  const occurrenceIndex = countOccurrencesBefore(containerEl.textContent, text, start);

  const color = state.jsonHlColor;
  const wrappers = [];
  const ok = wrapRangeNodes(range, () => {
    const el = document.createElement(mode === "highlight" ? "mark" : "span");
    el.className = mode === "highlight" ? "hl" : "ul";
    el.style.setProperty(mode === "highlight" ? "--hl-color" : "--ul-color", color);
    return el;
  }, wrappers);
  window.getSelection().removeAllRanges();
  j.activeRange = null;
  j.activeField = null;
  if (!ok) { alert("Không đánh dấu được đoạn này."); return; }

  const record = {
    id: `jm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    chapter: j.chapter,
    page: page.page,
    field,
    text, occurrenceIndex,
    type: mode,
    color,
    createdAt: new Date().toISOString(),
  };
  if (!state.jsonMarksByBook[j.book]) state.jsonMarksByBook[j.book] = [];
  state.jsonMarksByBook[j.book].push(record);
  wrappers.forEach((el) => el.dataset.markId = record.id);
  bindJsonMarkClicks();
  await persistJsonMarks(j.book).catch((e) => console.warn("Lưu mark lỗi:", e));
}

function markRelPath(cfg, book) {
  const booksPath = cfg.booksPath || "data";
  return GH.joinPath(booksPath, book, "mark.json");
}

async function persistJsonMarks(book) {
  const items = state.jsonMarksByBook[book] || [];
  await Store.saveMarkList(book, items).catch(() => {});
  if (isLocalBook(book)) return; // file local: chỉ lưu trên máy, không đẩy GitHub
  const cfg = await Store.getConfig();
  if (cfg && cfg.owner && cfg.repo && cfg.token) {
    const bcfg = state.toc.bookRepoByName.get(book) || GH.bookRepoCfg(cfg);
    await GH.putJSONArray(bcfg, markRelPath(bcfg, book), items, `Cập nhật highlight/gạch chân ${book}`);
  }
}

async function loadJsonMarksForBook(book) {
  let items = (await Store.getMarkList(book).catch(() => null)) || [];
  if (isLocalBook(book)) { state.jsonMarksByBook[book] = items; return; }
  const cfg = await Store.getConfig();
  if (cfg && cfg.owner && cfg.repo && cfg.token) {
    // Có thể bị gọi TRƯỚC khi loadChapter kịp xác định sách này ở repo nào (lúc hiện
    // ngay bản cache đầu tiên) -> nếu chưa biết, thử lần lượt từng repo như loadChapter.
    const known = state.toc.bookRepoByName.get(book);
    const candidates = known ? [known] : listAllBookRepoCfgs(cfg);
    for (const bcfg of candidates) {
      try {
        const remote = await GH.getJSONArray(bcfg, markRelPath(bcfg, book));
        if (remote) {
          items = remote.items;
          Store.saveMarkList(book, items).catch(() => {});
          if (!known) state.toc.bookRepoByName.set(book, bcfg);
          break;
        }
      } catch (e) { /* thử repo kế tiếp */ }
    }
  }
  state.jsonMarksByBook[book] = items;
}

// ---- Sửa nội dung trang JSON (dịch / phân tích) rồi đẩy lên GitHub ----
function renderEditableList(items, cls, title) {
  const rows = (items || []).map((it, idx) => `
    <div class="an-item edit ${cls}" data-idx="${idx}">
      <input type="text" class="an-edit-phrase" data-field="phrase" value="${escapeHtml(it.phrase || "")}" placeholder="Cụm từ / từ khóa">
      <textarea class="an-edit-explain" data-field="explain" rows="2" placeholder="Giải thích">${escapeHtml(it.explain || "")}</textarea>
    </div>`).join("");
  return `<div class="json-section">
    <div class="json-section-title">${title} (đang sửa)</div>
    ${rows || '<div class="an-empty">(không có mục nào để sửa)</div>'}
  </div>`;
}

function renderJsonEditForm() {
  const j = state.json;
  const page = j.pages[j.pageIdx];
  if (!page) return;
  els.pageIndB.textContent = `${j.pageIdx + 1}/${j.pages.length} (tr.${page.page ?? "?"}) — đang sửa`;

  let html = "";
  html += `<div class="json-section">
    <div class="json-section-title">Audio (đang sửa)</div>
    <input type="text" class="edit-translation" id="editAudio" placeholder="Tên file trong audio/${escapeHtml(j.book || "")}/… (để trống nếu trang này không có audio)" value="${escapeHtml(page.audio || "")}">
  </div>`;
  if (hasMode("summary")) {
    html += `<div class="json-section">
      <div class="json-section-title">Tóm tắt (đang sửa)</div>
      <textarea class="edit-translation" id="editSummary" rows="5" placeholder="Nội dung tổng quát, ý chính cần hiểu, phần cần tìm hiểu thêm…">${escapeHtml(page.summary || "")}</textarea>
    </div>`;
  }
  if (hasMode("translation")) {
    html += `<div class="json-section">
      <div class="json-section-title">Bản dịch (đang sửa)</div>
      <textarea class="edit-translation" id="editTranslation" rows="6" placeholder="Nhập bản dịch…">${escapeHtml(page.translation || "")}</textarea>
    </div>`;
  }
  if (hasMode("analysis")) {
    html += renderEditableList(page.grammar, "grammar", "Ngữ pháp");
    html += renderEditableList(page.analysis, "analysis", "Slang / Idiom / Collocation / Cụm từ");
  }
  // Bài tập: ở chế độ "Bài tập" luôn cho sửa/thêm; ở "Tất cả" chỉ hiện khi trang đã có bài tập.
  if (hasMode("exercises")) {
    html += `<div class="json-section">
      <div class="json-section-title">Bài tập (đang sửa)</div>
      <textarea class="edit-translation" id="editExercises" rows="10" placeholder="Câu 1: đáp án&#10;Câu hoàn chỉnh: …&#10;Dịch: …&#10;Giải thích: …&#10;&#10;(các câu cách nhau 1 dòng trống; để trống nếu trang không có bài tập)">${escapeHtml(page.exercises || "")}</textarea>
    </div>`;
  }
  html += `<div class="edit-actions json-edit-actions">
    <button id="btnJsonSave" class="btn-save">Cập nhật</button>
    <button id="btnJsonCancel" class="btn-cancel">Hủy</button>
  </div>
  <div id="jsonEditStatus" class="gh-hint"></div>`;

  els.jsonContent.innerHTML = html;
  $("#scrollB").scrollTop = 0;

  $("#btnJsonCancel").addEventListener("click", () => {
    state.json.editing = false;
    renderJsonPage();
  });
  $("#btnJsonSave").addEventListener("click", saveJsonEdits);
}

function applyEditableList(page, field) {
  const items = page[field] || [];
  els.jsonContent.querySelectorAll(`.an-item.edit.${field}`).forEach((el) => {
    const idx = Number(el.dataset.idx);
    if (!items[idx]) return;
    const phraseInput = el.querySelector('[data-field="phrase"]');
    const explainInput = el.querySelector('[data-field="explain"]');
    items[idx].phrase = phraseInput.value.trim();
    items[idx].explain = explainInput.value.trim();
  });
}

async function saveJsonEdits() {
  const statusEl = $("#jsonEditStatus");
  const localMode = isLocalBook(state.json.book);
  const cfg = localMode ? null : await Store.getConfig();
  if (!localMode && (!cfg || !cfg.owner || !cfg.repo || !cfg.token)) {
    statusEl.textContent = 'Chưa cấu hình GitHub — mở "☁" ở góc trên để cấu hình trước.';
    return;
  }

  const j = state.json;
  const page = j.pages[j.pageIdx];
  const audioInput = $("#editAudio");
  if (audioInput) page.audio = audioInput.value.trim();
  if (hasMode("summary")) {
    const taSum = $("#editSummary");
    if (taSum) page.summary = taSum.value;
  }
  if (hasMode("translation")) {
    const ta = $("#editTranslation");
    if (ta) page.translation = ta.value;
  }
  if (hasMode("analysis")) {
    applyEditableList(page, "grammar");
    applyEditableList(page, "analysis");
  }
  const taEx = $("#editExercises");
  if (taEx) {
    const v = taEx.value.trim();
    if (v) page.exercises = v;
    else delete page.exercises; // để trống -> bỏ hẳn trường, JSON trang này giống hệt kiểu cũ
  }

  statusEl.textContent = localMode ? "Đang lưu (chỉ trong trình duyệt)…" : "Đang cập nhật lên GitHub…";
  $("#btnJsonSave").disabled = true;
  $("#btnJsonCancel").disabled = true;
  try {
    const raw = j.raw || { pages: j.pages };
    raw.pages = j.pages;
    if (!localMode) {
      const bcfg = state.toc.bookRepoByName.get(j.book) || GH.bookRepoCfg(cfg);
      const booksPath = cfg.booksPath || "data";
      const relPath = GH.joinPath(booksPath, j.book, `${j.chapter}.json`);
      await GH.putTextFile(bcfg, relPath, JSON.stringify(raw, null, 2), `Cập nhật ${j.book}/${j.chapter} trang ${page.page ?? j.pageIdx + 1}`);
    }
    await Store.saveChapter(j.book, j.chapter, raw).catch(() => {});
    statusEl.textContent = localMode ? "Đã lưu trong trình duyệt ✓ (file gốc trên máy không bị sửa)" : "Đã cập nhật ✓";
    setTimeout(() => {
      state.json.editing = false;
      renderJsonPage();
    }, 600);
  } catch (e) {
    statusEl.textContent = `Lỗi đẩy lên GitHub: ${e.message}. Bấm "Cập nhật" để thử lại.`;
  } finally {
    $("#btnJsonSave").disabled = false;
    $("#btnJsonCancel").disabled = false;
  }
}

// ================= NHẬP & ĐẨY DỮ LIỆU LÊN GITHUB =================

function bindImportPanel() {
  els.btnImport.addEventListener("click", openImportPanel);
  $("#btnCloseImport").addEventListener("click", closeImportPanel);
  $("#btnCancelImport").addEventListener("click", closeImportPanel);
  els.importOverlay.addEventListener("click", closeImportPanel);
  $("#btnPickFolder").addEventListener("click", pickFolderAndPush);
}

// Danh sách repo sách hiện đổ vào dropdown import — giữ trong JS thay vì nhét vào DOM
// (dataset) để khỏi lộ token ra thuộc tính HTML không cần thiết.
let importRepoCfgs = [];

function openImportPanel() {
  els.importLog.innerHTML = "";
  els.importBookName.value = "";
  els.importOverlay.classList.remove("hidden");
  els.importPanel.classList.remove("hidden");
  populateImportRepoSelect();
}

// Đổ danh sách repo sách (chính + phụ) vào dropdown chọn nơi đẩy sách MỚI lên — chỉ
// hiện dropdown này khi có từ 2 repo trở lên (1 repo thì khỏi cần hỏi, đẩy thẳng vào đó).
async function populateImportRepoSelect() {
  const sel = $("#importRepoSelect");
  const label = $("#importRepoLabel");
  sel.innerHTML = "";
  const cfg = await Store.getConfig();
  if (!cfg || !cfg.owner) { importRepoCfgs = []; sel.classList.add("hidden"); label.classList.add("hidden"); return; }
  importRepoCfgs = listAllBookRepoCfgs(cfg);
  if (importRepoCfgs.length <= 1) {
    sel.classList.add("hidden");
    label.classList.add("hidden");
    return;
  }
  sel.classList.remove("hidden");
  label.classList.remove("hidden");
  importRepoCfgs.forEach((r, i) => {
    const opt = document.createElement("option");
    opt.value = String(i);
    opt.textContent = `${r.owner}/${r.repo}${i === 0 ? " (repo chính)" : ""}`;
    sel.appendChild(opt);
  });
}
function closeImportPanel() {
  els.importOverlay.classList.add("hidden");
  els.importPanel.classList.add("hidden");
}

function logImport(msg, cls) {
  const div = document.createElement("div");
  div.className = `import-log-line ${cls || ""}`;
  div.textContent = msg;
  els.importLog.appendChild(div);
  els.importLog.scrollTop = els.importLog.scrollHeight;
}

async function pickFolderAndPush() {
  const cfg = await Store.getConfig();
  if (!cfg || !cfg.owner || !cfg.repo || !cfg.token) {
    logImport('Chưa cấu hình GitHub — mở "☁" ở góc trên để cấu hình trước.', "err");
    return;
  }
  if (!("showDirectoryPicker" in window)) {
    logImport("Trình duyệt này không hỗ trợ chọn thư mục (cần Chrome/Edge trên máy tính).", "err");
    return;
  }

  let dirHandle;
  try {
    dirHandle = await window.showDirectoryPicker();
  } catch (e) {
    return; // người dùng bấm Hủy
  }

  const bookName = (els.importBookName.value.trim() || dirHandle.name).trim();
  els.importBookName.value = bookName;
  const selIdx = Number($("#importRepoSelect").value || 0);
  const bcfgPreview = importRepoCfgs[selIdx] || GH.bookRepoCfg(cfg);
  const targetPreview = GH.joinPath(cfg.booksPath || "data", bookName);
  logImport(`Đang đọc thư mục "${dirHandle.name}" → sẽ đẩy lên "${targetPreview}/" trong repo ${bcfgPreview.owner}/${bcfgPreview.repo} …`);

  const jsonFiles = [];
  for await (const [name, handle] of dirHandle.entries()) {
    if (handle.kind === "file" && /\.json$/i.test(name)) jsonFiles.push({ name, handle });
  }
  if (!jsonFiles.length) {
    logImport("Không tìm thấy file .json nào trong thư mục này.", "err");
    return;
  }
  jsonFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  const bcfg = bcfgPreview;
  const booksPath = cfg.booksPath || "data";
  let ok = 0, fail = 0;
  for (const jf of jsonFiles) {
    try {
      const file = await jf.handle.getFile();
      const text = await file.text();
      JSON.parse(text); // kiểm tra JSON hợp lệ trước khi đẩy lên
      const relPath = GH.joinPath(booksPath, bookName, jf.name);
      await GH.putTextFile(bcfg, relPath, text, `Cập nhật ${bookName}/${jf.name}`);
      logImport(`✓ Đã đẩy ${jf.name}`, "ok");
      ok++;
    } catch (e) {
      logImport(`✗ Lỗi ${jf.name}: ${e.message}`, "err");
      fail++;
    }
  }
  logImport(`Hoàn tất: ${ok} file thành công, ${fail} file lỗi.`, fail ? "err" : "ok");
  if (ok) state.toc.bookRepoByName.set(bookName, bcfg); // nhớ luôn, khỏi phải dò lại repo cho sách này
}

// ================= Chọn text -> toolbar Highlight/Gạch chân/Add (Pane A) =================
function bindSelectionHandlers() {
  document.addEventListener("mouseup", handleSelectionEnd);
  document.addEventListener("touchend", handleSelectionEnd);
}

function handleSelectionEnd(e) {
  // Đừng đóng toolbar nếu người dùng đang bấm chính vào toolbar/panel
  if (e && e.target && (e.target.closest("#hlToolbar") || e.target.closest("#addPanel"))) return;
  // Đang ở chế độ "thêm text" (chấm điểm trên PDF) -> bỏ qua toolbar Highlight/Gạch chân/Add
  // để khỏi chồng lên nhau, chấm vào đâu cũng chỉ để đặt text.
  if (state.addTextMode) return;

  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.toString().trim() === "") { hideHlToolbar(); return; }

  const range = sel.getRangeAt(0);
  const anchorEl = range.commonAncestorContainer.nodeType === 1
    ? range.commonAncestorContainer
    : range.commonAncestorContainer.parentElement;
  const textLayerEl = anchorEl ? anchorEl.closest(".textLayer") : null;

  if (textLayerEl) {
    const slot = textLayerEl.id.replace("textLayer", "");
    state.activeRange = range.cloneRange();
    state.activeText = sel.toString().trim();
    state.activeSlot = slot;
    state.activePage = state.panes[slot].pageNum;

    const rect = range.getBoundingClientRect();
    els.hlToolbar.classList.remove("hidden");
    const tbH = els.hlToolbar.offsetHeight || 44;
    const tbW = els.hlToolbar.offsetWidth || 220;
    // Ưu tiên hiện PHÍA DƯỚI đoạn được chọn để tránh đè lên popup Copy/Look Up của iOS
    let top = rect.bottom + 10;
    if (top + tbH > window.innerHeight - 8) top = Math.max(8, rect.top - tbH - 10);
    let left = Math.min(Math.max(8, rect.left), window.innerWidth - tbW - 8);
    els.hlToolbar.style.top = top + "px";
    els.hlToolbar.style.left = left + "px";
    return;
  }
  hideHlToolbar();

  // Chọn text trong cột JSON (Tóm tắt/Bản dịch) — không có toolbar nổi, chỉ ghi nhớ
  // vùng đã chọn để bấm nút Highlight/Gạch chân cố định trên thanh công cụ cột B.
  const fieldEl = anchorEl ? anchorEl.closest(".translation-text[data-field]") : null;
  if (fieldEl && !state.json.editing) {
    state.json.activeField = fieldEl.dataset.field;
    state.json.activeRange = range.cloneRange();
  } else {
    state.json.activeField = null;
    state.json.activeRange = null;
  }
}

function hideHlToolbar() { els.hlToolbar.classList.add("hidden"); }

function bindHlToolbar() {
  els.hlToolbar.querySelectorAll(".hl-act-btn[data-act]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const act = btn.dataset.act;
      if (act === "highlight" || act === "underline") {
        state.hlMode = act;
        applyMark(state.hlMode, state.hlColor);
      } else if (act === "add") {
        openAddPanel();
      }
    });
  });
  els.hlToolbar.querySelectorAll(".swatch").forEach((sw) => {
    sw.addEventListener("click", () => {
      state.hlColor = sw.dataset.color;
      applyMark(state.hlMode, state.hlColor);
    });
  });
}

// Bọc mọi text-node giao với range bằng 1 phần tử (mark/span), kể cả khi
// selection cắt ngang nhiều <span> dòng khác nhau của pdf.js text layer.
function wrapRangeNodes(range, makeWrapper, outWrappers) {
  const root = range.commonAncestorContainer;
  let textNodes = [];
  if (root.nodeType === 3) {
    textNodes = [root];
  } else {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        try { return range.intersectsNode(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT; }
        catch (e) { return NodeFilter.FILTER_REJECT; }
      },
    });
    let n;
    while ((n = walker.nextNode())) textNodes.push(n);
  }
  let wrapped = 0;
  textNodes.forEach((node) => {
    if (!node.parentNode) return;
    const isStart = node === range.startContainer;
    const isEnd = node === range.endContainer;
    let start = isStart ? range.startOffset : 0;
    let end = isEnd ? range.endOffset : node.length;
    if (start >= end) return;
    let target = node;
    if (end < target.length) target.splitText(end);
    if (start > 0) target = target.splitText(start);
    const wrapper = makeWrapper();
    target.parentNode.insertBefore(wrapper, target);
    wrapper.appendChild(target);
    wrapped++;
    if (outWrappers) outWrappers.push(wrapper);
  });
  return wrapped;
}

function applyMark(mode, color) {
  const range = state.activeRange;
  if (!range) return;
  const slot = state.activeSlot;
  const pane = state.panes[slot];
  const wrappers = [];
  const ok = wrapRangeNodes(range, () => {
    const el = document.createElement(mode === "highlight" ? "mark" : "span");
    el.className = mode === "highlight" ? "hl" : "ul";
    el.style.setProperty(mode === "highlight" ? "--hl-color" : "--ul-color", color);
    return el;
  }, wrappers);
  if (!ok) alert("Không đánh dấu được đoạn này. Thử chọn lại đoạn text trong 1 dòng.");
  else saveNewHighlight(slot, pane, mode, color, wrappers);
  window.getSelection().removeAllRanges();
  hideHlToolbar();
}

// ---------- Lưu highlight/gạch chân để lần sau mở lại vẫn còn ----------
// Đổi vị trí các <mark>/<span> vừa bọc (theo pixel trên màn hình) sang tọa độ PDF
// (đơn vị PDF, không phụ thuộc zoom) để lưu lại và vẽ lại chính xác dù zoom khác đi.
function saveNewHighlight(slot, pane, mode, color, wrappers) {
  if (!pane.viewport || !wrappers.length) return;
  const pe = paneEls(slot);
  const canvasRect = pe.canvas.getBoundingClientRect();
  const quads = wrappers.map((el) => {
    const r = el.getBoundingClientRect();
    const left = r.left - canvasRect.left;
    const top = r.top - canvasRect.top;
    const p1 = pane.viewport.convertToPdfPoint(left, top);
    const p2 = pane.viewport.convertToPdfPoint(left + r.width, top + r.height);
    return [Math.min(p1[0], p2[0]), Math.min(p1[1], p2[1]), Math.max(p1[0], p2[0]), Math.max(p1[1], p2[1])];
  }).filter(Boolean);
  if (!quads.length) return;

  const record = {
    id: `h_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    page: pane.pageNum,
    mode,
    color,
    quads,
    createdAt: new Date().toISOString(),
  };
  if (!pane.highlightsByPage[record.page]) pane.highlightsByPage[record.page] = [];
  pane.highlightsByPage[record.page].push(record);
  persistHighlights(pane).catch((e) => console.warn("Lưu highlight lỗi:", e));
}

// Gộp toàn bộ highlight của pane (mọi trang) thành 1 mảng để lưu.
function flattenHighlights(pane) {
  const all = [];
  Object.keys(pane.highlightsByPage || {}).forEach((p) => {
    (pane.highlightsByPage[p] || []).forEach((r) => all.push(r));
  });
  return all;
}

// Đường dẫn file JSON sidecar lưu highlight của 1 file PDF cụ thể trên GitHub.
function highlightsRelPath(cfg, pane) {
  const prefix = cfg.highlightsPrefix || "highlights";
  if (pane.source && pane.source.type === "github" && pane.source.path) {
    return `${prefix}/${pane.source.path}.json`;
  }
  const safeName = (pane.name || "unnamed").replace(/[^a-zA-Z0-9._-]/g, "_");
  const size = (pane.source && pane.source.size) || 0;
  return `${prefix}/local/${safeName}_${size}.json`;
}

// Ghi lại toàn bộ highlight của pane: lưu local (IndexedDB) ngay lập tức để không
// mất dữ liệu, và đẩy lên GitHub (nếu đã cấu hình) để "lưu trực tiếp vào file",
// không chỉ dựa vào bộ nhớ trình duyệt — dùng chung cho cả PDF mở từ máy lẫn từ GitHub.
async function persistHighlights(pane) {
  const items = flattenHighlights(pane);
  await Store.saveHighlights(pane.pdfId, items);
  // Không tự đẩy GitHub nữa: đánh dấu "chưa đồng bộ", người dùng xác nhận đường dẫn rồi mới đẩy.
  hlSetDirty(pane, true);
}

// ---- File highlight/ghi chú trên GitHub: người dùng tự CHỌN file đang dùng, tự quyết định lưu đè / lưu file mới ----
const hlDirtyKey = (pane) => "hl_dirty_" + pane.pdfId;
const hlPathKey = (pane) => "hl_path_" + pane.pdfId;
function hlIsDirty(pane) {
  try { return !!pane.pdfId && localStorage.getItem(hlDirtyKey(pane)) === "1"; } catch (e) { return !!pane.hlDirty; }
}
function hlSetDirty(pane, on) {
  pane.hlDirty = on;
  try {
    if (on) localStorage.setItem(hlDirtyKey(pane), "1"); else localStorage.removeItem(hlDirtyKey(pane));
  } catch (e) { /* bỏ qua */ }
  hlUpdateSyncBar();
}
function hlPathFor(cfg, pane) {
  let o = null;
  try { o = localStorage.getItem(hlPathKey(pane)); } catch (e) { /* bỏ qua */ }
  return o || highlightsRelPath(cfg, pane);
}
function hlRememberPath(pane, path) {
  pane.hlActive = path;
  try { localStorage.setItem(hlPathKey(pane), path); } catch (e) { /* bỏ qua */ }
}
const hlHasCfg = (cfg) => !!(cfg && cfg.owner && cfg.repo && cfg.token);
function hlAnyDirty() {
  return Object.keys(state.panes).some((k) => state.panes[k].pdfId && hlIsDirty(state.panes[k]));
}
function hlPaneSlot() {
  return Object.keys(state.panes).find((k) => state.panes[k].pdfId) || null;
}
// Gộp theo id: mục có ở cả hai thì lấy bản của "primary"; mục chỉ có ở "other" được giữ lại.
function hlMergeById(primary, other) {
  const ids = new Set(primary.map((r) => r && r.id));
  return primary.concat(other.filter((r) => r && !ids.has(r.id)));
}
function hlSetPaneItems(slot, items) {
  const pane = state.panes[slot];
  const byPage = {};
  items.forEach((r) => { (byPage[r.page] = byPage[r.page] || []).push(r); });
  pane.highlightsByPage = byPage;
  renderHighlightOverlay(slot);
}
async function hlUpdateSyncBar() {
  let bar = document.getElementById("hlSyncBar");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "hlSyncBar";
    bar.className = "hl-sync-bar hidden";
    document.body.appendChild(bar);
  }
  const slot = hlPaneSlot();
  if (!slot) { bar.classList.add("hidden"); return; }
  const pane = state.panes[slot];
  const cfg = await Store.getConfig().catch(() => null);
  const dirty = hlIsDirty(pane);
  if (!hlHasCfg(cfg) && !dirty) { bar.classList.add("hidden"); return; }
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const file = pane.hlActive ? esc(pane.hlActive) : "<i>chưa có file trên GitHub</i>";
  bar.classList.toggle("dirty", dirty);
  bar.innerHTML = `<span class="hl-sync-file" title="File highlight/ghi chú đang dùng">📄 ${file}</span>` +
    (dirty ? '<span class="hl-sync-warn">⚠ chưa lưu lên GitHub</span>' : "") +
    '<button type="button" id="hlPickBtn">Đổi file…</button>' +
    `<button type="button" id="hlSaveBtn" class="${dirty ? "primary" : ""}">Lưu lên GitHub…</button>`;
  bar.classList.remove("hidden");
  bar.querySelector("#hlPickBtn").addEventListener("click", hlPickDialog);
  bar.querySelector("#hlSaveBtn").addEventListener("click", hlSaveDialog);
}

function hlOverlay(html) {
  const ov = document.createElement("div");
  ov.className = "hl-sync-overlay";
  ov.innerHTML = `<div class="hl-sync-dlg">${html}</div>`;
  document.body.appendChild(ov);
  return ov;
}
const hlRel = (cfg, fullp) => {
  const dp = GH.joinPath(cfg.dataPrefix);
  return dp && fullp.startsWith(dp + "/") ? fullp.slice(dp.length + 1) : fullp;
};
// Liệt kê đệ quy các file .json trong thư mục highlights/ của repo (tối đa vài tầng).
async function hlListFiles(cfg) {
  const root = GH.joinPath(cfg.dataPrefix, cfg.highlightsPrefix || "highlights");
  const out = [];
  async function walk(dir, depth) {
    if (depth > 5 || out.length > 300) return;
    const entries = await GH.listDir(cfg, dir);
    for (const e of entries) {
      if (e.type === "dir") await walk(e.path, depth + 1);
      else if (/\.json$/i.test(e.name)) out.push(hlRel(cfg, e.path));
    }
  }
  await walk(root, 0);
  return out.sort();
}

async function hlLoadFile(slot, cfg, path) {
  const pane = state.panes[slot];
  const remote = await GH.getJSONArray(cfg, path);
  if (!remote.sha) throw new Error("File không tồn tại trên GitHub: " + path);
  pane.hlSha = remote.sha;
  hlRememberPath(pane, path);
  await Store.saveHighlights(pane.pdfId, remote.items).catch(() => {});
  hlSetDirty(pane, false);
  hlSetPaneItems(slot, remote.items);
}

async function hlPickDialog() {
  const slot = hlPaneSlot();
  if (!slot) return;
  const pane = state.panes[slot];
  const cfg = await Store.getConfig();
  if (!hlHasCfg(cfg)) { alert("Chưa cấu hình GitHub — bấm ☁ ở góc trên trước."); return; }
  const ov = hlOverlay('<b>Chọn file highlight / ghi chú để hiển thị</b>' +
    '<p>Các file có trong thư mục highlights/ của repo:</p>' +
    '<select id="hlPickList" size="8" style="width:100%"></select>' +
    '<p>Hoặc nhập đường dẫn khác:</p><input type="text" id="hlPickPath">' +
    '<div class="hl-sync-st" id="hlPickSt">Đang tải danh sách…</div>' +
    '<div class="hl-sync-act"><button type="button" id="hlPickOk" class="btn-save">Mở file này</button>' +
    '<button type="button" id="hlPickNo" class="btn-cancel">Hủy</button></div>');
  const list = ov.querySelector("#hlPickList"), inp = ov.querySelector("#hlPickPath"), st = ov.querySelector("#hlPickSt");
  const close = () => ov.remove();
  ov.querySelector("#hlPickNo").addEventListener("click", close);
  list.addEventListener("change", () => { inp.value = list.value; });
  inp.value = pane.hlActive || "";
  hlListFiles(cfg).then((files) => {
    files.forEach((f) => {
      const o = document.createElement("option");
      o.value = f; o.textContent = f + (f === pane.hlActive ? "   ← đang dùng" : "");
      if (f === pane.hlActive) o.selected = true;
      list.appendChild(o);
    });
    st.textContent = files.length ? "" : "Chưa có file nào trong highlights/. Bạn có thể nhập đường dẫn thủ công.";
  }).catch((e) => { st.textContent = "Không liệt kê được: " + e.message; });
  ov.querySelector("#hlPickOk").addEventListener("click", async () => {
    const path = inp.value.trim().replace(/^\/+/, "");
    if (!path) { st.textContent = "Hãy chọn hoặc nhập một đường dẫn."; return; }
    if (hlIsDirty(pane) && !confirm("Bạn có thay đổi CHƯA LƯU lên GitHub. Mở file khác sẽ bỏ các thay đổi đó.\nOK = bỏ và mở file đã chọn, Cancel = quay lại (hãy bấm 'Lưu lên GitHub…' trước).")) return;
    st.textContent = "Đang tải file…";
    ov.querySelector("#hlPickOk").disabled = true;
    try { await hlLoadFile(slot, cfg, path); close(); }
    catch (e) { st.textContent = "Lỗi: " + e.message; ov.querySelector("#hlPickOk").disabled = false; }
  });
}

async function hlSaveDialog() {
  const slot = hlPaneSlot();
  if (!slot) return;
  const pane = state.panes[slot];
  const cfg = await Store.getConfig();
  if (!hlHasCfg(cfg)) {
    alert("Chưa cấu hình GitHub — bấm ☁ ở góc trên để nhập username, repo và token trước.");
    return;
  }
  const active = pane.hlActive || "";
  const ov = hlOverlay('<b>Lưu highlight / ghi chú lên GitHub</b>' +
    `<p>File đang dùng: <code>${active ? active.replace(/</g, "&lt;") : "(chưa có)"}</code></p>` +
    '<p>Lưu vào file (giữ nguyên đường dẫn = ghi đè file đang dùng; đổi đường dẫn = lưu thành file khác/mới):</p>' +
    '<input type="text" id="hlSyncPath"><div class="hl-sync-hint" id="hlSyncHint"></div><div class="hl-sync-st" id="hlSyncSt"></div>' +
    '<div class="hl-sync-act"><button type="button" id="hlSyncOk" class="btn-save">Lưu</button>' +
    '<button type="button" id="hlSyncNo" class="btn-cancel">Hủy</button></div>');
  const inp = ov.querySelector("#hlSyncPath"), st = ov.querySelector("#hlSyncSt"), hint = ov.querySelector("#hlSyncHint");
  inp.value = active || hlPathFor(cfg, pane);
  const close = () => ov.remove();
  const norm = () => inp.value.trim().replace(/^\/+/, "");
  const refreshHint = () => {
    const p = norm();
    hint.textContent = !p ? "" : p === active
      ? "→ Ghi đè file đang dùng (đã gồm nội dung cũ + nội dung mới của bạn)."
      : "→ Lưu sang file khác. Nếu file này đã tồn tại, nội dung của nó sẽ bị thay bằng danh sách hiện tại (sẽ hỏi lại).";
  };
  inp.addEventListener("input", refreshHint); refreshHint();
  ov.querySelector("#hlSyncNo").addEventListener("click", close);
  ov.querySelector("#hlSyncOk").addEventListener("click", async () => {
    const path = norm();
    if (!path) { st.textContent = "Đường dẫn không được để trống."; return; }
    const okBtn = ov.querySelector("#hlSyncOk");
    okBtn.disabled = true; st.textContent = "Đang kiểm tra GitHub…";
    try {
      let items = flattenHighlights(pane);
      const cur = await GH.getJSONArray(cfg, path);
      if (path === active) {
        // Ghi đè file đang dùng: nếu file đã bị sửa từ nơi khác sau lúc mở thì hỏi gộp
        if (cur.sha && pane.hlSha !== cur.sha) {
          if (!confirm("File trên GitHub đã thay đổi từ lúc bạn mở (có thể do máy khác).\nOK = GỘP (giữ cả mục mới trên GitHub và mục của bạn)\nCancel = dừng lại, không lưu.")) {
            st.textContent = "Đã dừng, chưa lưu."; okBtn.disabled = false; return;
          }
          items = hlMergeById(items, cur.items);
        }
      } else if (cur.sha) {
        if (!confirm(`File "${path}" đã tồn tại trên GitHub và sẽ bị GHI ĐÈ hoàn toàn bằng danh sách hiện tại.\nOK = ghi đè, Cancel = quay lại.`)) {
          st.textContent = "Đã dừng, chưa lưu."; okBtn.disabled = false; return;
        }
      }
      st.textContent = "Đang đẩy lên GitHub…";
      await GH.putJSONArray(cfg, path, items, `Cập nhật highlight ${pane.name || ""}`);
      const after = await GH.getJSONArray(cfg, path).catch(() => ({ sha: null }));
      pane.hlSha = after.sha || null;
      hlRememberPath(pane, path);
      await Store.saveHighlights(pane.pdfId, items).catch(() => {});
      hlSetPaneItems(slot, items);
      hlSetDirty(pane, false);
      close();
    } catch (e) {
      st.textContent = "Lỗi: " + e.message + ". Bấm Lưu để thử lại.";
      okBtn.disabled = false;
    }
  });
  inp.focus();
}
window.addEventListener("beforeunload", (e) => {
  if (hlAnyDirty()) { e.preventDefault(); e.returnValue = ""; }
});

// Tải highlight cho pane: dùng file GitHub người dùng đã chọn cho PDF này (hoặc đường dẫn mặc định
// nếu chưa chọn). Nếu còn thay đổi chưa lưu thì giữ bản trên máy, không kéo bản GitHub về đè.
async function loadHighlightsForPane(slot) {
  const pane = state.panes[slot];
  if (!pane.pdfId) return;
  let items = (await Store.getHighlights(pane.pdfId).catch(() => null)) || [];
  const cfg = await Store.getConfig();
  const hasCfg = hlHasCfg(cfg);
  let remoteFound = false;
  pane.hlSha = null;
  if (hasCfg) {
    const path = hlPathFor(cfg, pane);
    pane.hlActive = null;
    if (!hlIsDirty(pane)) {
      try {
        const remote = await GH.getJSONArray(cfg, path);
        if (remote && remote.sha) {
          items = remote.items; remoteFound = true; pane.hlSha = remote.sha; pane.hlActive = path;
          Store.saveHighlights(pane.pdfId, items).catch(() => {});
        }
      } catch (e) { /* offline hoặc chưa có file — dùng bản local đã có */ }
    } else {
      pane.hlActive = path;
      try { const r = await GH.getJSONArray(cfg, path); pane.hlSha = r.sha; } catch (e) { /* bỏ qua */ }
    }
  }
  // Có dữ liệu trên máy nhưng chưa có bản trên GitHub (tạo trước khi cấu hình) -> báo chưa đồng bộ
  if (hasCfg && !hlIsDirty(pane) && items.length && !remoteFound) hlSetDirty(pane, true);
  hlSetPaneItems(slot, items);
  hlUpdateSyncBar();
}

// Vẽ lại các highlight/gạch chân đã lưu của TRANG ĐANG MỞ, đổi từ tọa độ PDF
// sang tọa độ màn hình theo viewport hiện tại (đúng dù đã zoom khác lúc tạo).
function renderHighlightOverlay(slot) {
  const pane = state.panes[slot];
  const pe = paneEls(slot);
  if (!pe.highlightLayer) return;
  pe.highlightLayer.innerHTML = "";
  if (!pane.viewport) return;
  const records = (pane.highlightsByPage && pane.highlightsByPage[pane.pageNum]) || [];
  records.forEach((record) => {
    if (record.mode === "text") { renderTextBox(slot, pane, pe, record); return; }
    if (record.mode === "ink") { renderInk(pane, pe, record); return; }
    (record.quads || []).forEach((q) => {
      const p1 = pane.viewport.convertToViewportPoint(q[0], q[1]);
      const p2 = pane.viewport.convertToViewportPoint(q[2], q[3]);
      const left = Math.min(p1[0], p2[0]);
      const top = Math.min(p1[1], p2[1]);
      const width = Math.abs(p2[0] - p1[0]);
      const height = Math.abs(p2[1] - p1[1]);
      const el = document.createElement("div");
      el.dataset.id = record.id;
      if (record.mode === "underline") {
        el.className = "persist-ul";
        el.style.left = left + "px";
        el.style.top = top + "px";
        el.style.width = width + "px";
        el.style.height = height + "px";
        el.style.borderBottomWidth = "3px";
        el.style.borderBottomColor = record.color;
      } else {
        el.className = "persist-hl";
        el.style.left = left + "px";
        el.style.top = top + "px";
        el.style.width = width + "px";
        el.style.height = height + "px";
        el.style.background = record.color;
      }
      el.title = "Chạm để xóa đánh dấu này";
      el.addEventListener("click", () => deleteHighlight(slot, record.id));
      pe.highlightLayer.appendChild(el);
    });
  });
}

// Nét viết tay (chỉ hiển thị): record.paths là path SVG theo tọa độ PDF.
function renderInk(pane, pe, record) {
  const NS = "http://www.w3.org/2000/svg", vp = pane.viewport;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("width", vp.width);
  svg.setAttribute("height", vp.height);
  svg.style.cssText = "position:absolute;left:0;top:0;pointer-events:none";
  (record.paths || []).forEach((d) => {
    const p = document.createElementNS(NS, "path");
    p.setAttribute("d", d);
    p.setAttribute("transform", `matrix(${vp.transform.join(" ")})`);
    p.setAttribute("fill", record.width ? "none" : record.color);
    if (record.width) {
      p.setAttribute("stroke", record.color);
      p.setAttribute("stroke-width", record.width);
      p.setAttribute("stroke-linecap", "round");
    }
    svg.appendChild(p);
  });
  pe.highlightLayer.appendChild(svg);
}

function deleteHighlight(slot, id) {
  const pane = state.panes[slot];
  if (!confirm("Xóa đánh dấu này?")) return;
  Object.keys(pane.highlightsByPage || {}).forEach((p) => {
    pane.highlightsByPage[p] = (pane.highlightsByPage[p] || []).filter((r) => r.id !== id);
  });
  renderHighlightOverlay(slot);
  persistHighlights(pane).catch((e) => console.warn("Xóa highlight lỗi:", e));
}

// ---------- Thêm text tự do lên PDF (nút "🔤" bên thanh công cụ cột JSON) ----------
// Dùng CHUNG kho lưu trữ với highlight/gạch chân (pane.highlightsByPage, persistHighlights,
// loadHighlightsForPane, deleteHighlight — tất cả đều generic theo "id", không quan tâm record
// là loại gì) — record ở đây có { mode: "text", x, y (toạ độ PDF, góc trên-trái), w (bề rộng
// khung, đơn vị PDF), fontSize (đơn vị PDF), color, text }. x/y/w/fontSize lưu theo đơn vị PDF
// (không phụ thuộc zoom) rồi nhân với pane.viewport.scale lúc vẽ, y hệt cách quads của
// highlight/gạch chân đang làm, để phóng to/thu nhỏ vẫn đúng tỉ lệ.
const TEXT_BOX_DEFAULT_W = 180;
const DEFAULT_TEXT_FONT_SIZE = 14;
let textAddCtx = null; // { mode: "create"|"edit", slot, page, x, y, record? } — đang sửa gì trong popup

function bindAddTextTool() {
  const pe = paneEls("A");
  let down = null;

  // "Chấm 1 điểm" = pointerdown rồi pointerup gần như tại chỗ (không phải kéo/cuộn).
  pe.pageWrap.addEventListener("pointerdown", (e) => {
    if (!state.addTextMode) return;
    if (e.target.closest(".persist-text")) return; // để chính text đó tự xử lý (xem bindTextBoxInteractions)
    down = { x: e.clientX, y: e.clientY, id: e.pointerId };
  });
  pe.pageWrap.addEventListener("pointerup", (e) => {
    if (!state.addTextMode || !down || down.id !== e.pointerId) { down = null; return; }
    const dx = e.clientX - down.x, dy = e.clientY - down.y;
    down = null;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) return; // đang cuộn/kéo, không phải chấm điểm
    if (e.target.closest(".persist-text")) return;
    handlePlaceNewText(e);
  });
  pe.pageWrap.addEventListener("pointercancel", () => { down = null; });

  $("#btnAddTextMode").addEventListener("click", () => {
    state.addTextMode = !state.addTextMode;
    $("#btnAddTextMode").classList.toggle("active", state.addTextMode);
    pe.pageWrap.classList.toggle("text-add-mode", state.addTextMode);
    if (!state.addTextMode) closeTextAddPanel();
  });

  // "👁" ẩn/hiện toàn bộ text đã thêm lên PDF (không xoá gì, chỉ tạm giấu khỏi màn hình).
  $("#btnToggleTextBoxes").addEventListener("click", () => {
    state.textBoxesVisible = !state.textBoxesVisible;
    $("#btnToggleTextBoxes").classList.toggle("active", !state.textBoxesVisible);
    pe.highlightLayer.classList.toggle("text-boxes-hidden", !state.textBoxesVisible);
  });

  bindTextAddPanel();
}

function handlePlaceNewText(e) {
  const pane = state.panes.A;
  if (!pane.pdfDoc || !pane.viewport) { alert("Chưa mở PDF nào ở cột này."); return; }
  const pe = paneEls("A");
  const canvasRect = pe.canvas.getBoundingClientRect();
  const left = e.clientX - canvasRect.left;
  const top = e.clientY - canvasRect.top;
  if (left < 0 || top < 0 || left > canvasRect.width || top > canvasRect.height) return; // chấm ra ngoài trang
  const p = pane.viewport.convertToPdfPoint(left, top);
  openTextAddPanel({
    mode: "create", slot: "A", page: pane.pageNum,
    x: p[0], y: p[1], clientX: e.clientX, clientY: e.clientY,
  });
}

// Vẽ 1 record loại "text" lên highlightLayer (tọa độ PDF -> tọa độ màn hình theo viewport
// hiện tại, giống hệt cách renderHighlightOverlay đổi tọa độ cho quads highlight/gạch chân).
// KHÔNG set width cố định: phần tử absolute chỉ có left/top (không có right) nên trình duyệt
// tự co theo đúng độ dài của chữ; chỉ giới hạn maxWidth để chữ quá dài không tràn ra ngoài
// mép phải trang.
function renderTextBox(slot, pane, pe, record) {
  const p = pane.viewport.convertToViewportPoint(record.x, record.y);
  const scale = pane.viewport.scale || pane.scale || 1;
  const el = document.createElement("div");
  el.className = "persist-text";
  el.dataset.id = record.id;
  el.style.left = p[0] + "px";
  el.style.top = p[1] + "px";
  el.style.maxWidth = Math.max(40, (pe.canvas.clientWidth || 0) - p[0] - 4) + "px";
  el.style.fontSize = Math.max(4, (record.fontSize || DEFAULT_TEXT_FONT_SIZE) * scale) + "px";
  el.style.color = record.color || "#211C15";
  el.textContent = record.text || "";
  el.title = "Chạm để sửa, kéo để di chuyển";
  bindTextBoxInteractions(slot, el, record);
  pe.highlightLayer.appendChild(el);
}

// Chạm (không di chuyển) -> mở popup sửa nội dung. Kéo (di chuyển rõ ràng) -> đổi vị trí,
// lưu lại tọa độ PDF mới khi thả tay. Luôn hoạt động, không cần bật chế độ "🔤".
function bindTextBoxInteractions(slot, el, record) {
  let start = null, moved = false;
  el.addEventListener("pointerdown", (e) => {
    e.stopPropagation(); // đừng để bindAddTextTool ở pageWrap coi đây là 1 lần chấm điểm mới
    start = { x: e.clientX, y: e.clientY, left: el.offsetLeft, top: el.offsetTop };
    moved = false;
    try { el.setPointerCapture(e.pointerId); } catch (err) { /* bỏ qua */ }
  });
  el.addEventListener("pointermove", (e) => {
    if (!start) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
    if (!moved) return;
    el.style.left = (start.left + dx) + "px";
    el.style.top = (start.top + dy) + "px";
  });
  const finish = () => {
    if (!start) return;
    const wasMoved = moved;
    start = null; moved = false;
    if (wasMoved) commitTextBoxMove(slot, record, el);
    else openTextAddPanel({ mode: "edit", slot, record });
  };
  el.addEventListener("pointerup", finish);
  el.addEventListener("pointercancel", () => { start = null; moved = false; });
}

function commitTextBoxMove(slot, record, el) {
  const pane = state.panes[slot];
  if (!pane.viewport) return;
  const pe = paneEls(slot);
  const canvasRect = pe.canvas.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  const p = pane.viewport.convertToPdfPoint(elRect.left - canvasRect.left, elRect.top - canvasRect.top);
  record.x = p[0]; record.y = p[1];
  persistHighlights(pane).catch((e) => console.warn("Lưu vị trí text lỗi:", e));
}

// ---- Popup nhập nội dung/cỡ chữ (thêm mới hoặc sửa text đã đặt) — kéo thả tự do ----
function openTextAddPanel(opts) {
  textAddCtx = opts;
  const isEdit = opts.mode === "edit";
  const record = opts.record;

  els.textAddInput.value = isEdit ? (record.text || "") : "";
  const size = isEdit ? (record.fontSize || DEFAULT_TEXT_FONT_SIZE) : (state.textFontSize || DEFAULT_TEXT_FONT_SIZE);
  state.textFontSize = size;
  $("#textSizeValue").textContent = String(size);
  els.textAddStatus.textContent = "";
  $("#btnTextAddDelete").classList.toggle("hidden", !isEdit);

  let clientX = opts.clientX, clientY = opts.clientY;
  if (clientX == null || clientY == null) {
    // Mở từ việc chạm sửa 1 text đã đặt sẵn -> lấy vị trí hiện tại của nó trên màn hình.
    const el = document.querySelector(`.persist-text[data-id="${record.id}"]`);
    if (el) { const r = el.getBoundingClientRect(); clientX = r.left; clientY = r.bottom + 6; }
    else { clientX = window.innerWidth / 2; clientY = window.innerHeight / 2; }
  }
  const panelW = 280;
  const left = Math.min(Math.max(8, clientX), window.innerWidth - panelW - 8);
  const top = Math.min(Math.max(8, clientY), window.innerHeight - 260);
  els.textAddPanel.style.left = left + "px";
  els.textAddPanel.style.top = top + "px";

  els.textAddPanel.classList.remove("hidden");
  els.textAddInput.focus();
}

function closeTextAddPanel() {
  els.textAddPanel.classList.add("hidden");
  textAddCtx = null;
}

function stepTextSize(delta) {
  const cur = Number($("#textSizeValue").textContent) || DEFAULT_TEXT_FONT_SIZE;
  const next = Math.min(48, Math.max(4, cur + delta));
  $("#textSizeValue").textContent = String(next);
  state.textFontSize = next;
}

async function submitTextAdd() {
  if (!textAddCtx) return;
  const text = els.textAddInput.value.trim();
  if (!text) { els.textAddStatus.textContent = "Chưa nhập nội dung."; return; }
  const fontSize = Number($("#textSizeValue").textContent) || DEFAULT_TEXT_FONT_SIZE;
  const ctx = textAddCtx;
  const slot = ctx.slot;
  const pane = state.panes[slot];

  if (ctx.mode === "edit") {
    ctx.record.text = text;
    ctx.record.fontSize = fontSize;
  } else {
    const record = {
      id: `t_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      page: ctx.page,
      mode: "text",
      x: ctx.x, y: ctx.y,
      w: TEXT_BOX_DEFAULT_W,
      fontSize,
      color: state.jsonHlColor,
      text,
      createdAt: new Date().toISOString(),
    };
    if (!pane.highlightsByPage[record.page]) pane.highlightsByPage[record.page] = [];
    pane.highlightsByPage[record.page].push(record);
  }
  renderHighlightOverlay(slot);

  // QUAN TRỌNG: đợi lưu xong (kể cả đẩy GitHub nếu có cấu hình) rồi mới đóng popup, và báo lỗi
  // rõ ràng nếu thất bại — trước đây bấm Lưu là đóng popup ngay, lưu chạy ngầm phía sau, nên nếu
  // đẩy GitHub lỗi (mạng chập chờn…) thì lần load sau bị đè lại bằng bản trên GitHub (thiếu text
  // vừa thêm) mà không hề biết, tưởng đã lưu xong nhưng mở lại thì mất.
  els.textAddStatus.textContent = "Đang lưu…";
  $("#btnTextAddSubmit").disabled = true;
  $("#btnTextAddCancel").disabled = true;
  try {
    await persistHighlights(pane);
    els.textAddStatus.textContent = "Đã lưu trên máy ✓ (chưa đồng bộ GitHub)";
    setTimeout(closeTextAddPanel, 500);
  } catch (e) {
    els.textAddStatus.textContent = `Lỗi khi lưu: ${e.message}. Bấm "Lưu" để thử lại (đã lưu tạm trên máy, chưa chắc đã đẩy lên GitHub).`;
  } finally {
    $("#btnTextAddSubmit").disabled = false;
    $("#btnTextAddCancel").disabled = false;
  }
}

function bindTextAddPanel() {
  $("#btnCloseTextAdd").addEventListener("click", closeTextAddPanel);
  $("#btnTextAddCancel").addEventListener("click", closeTextAddPanel);
  $("#btnTextAddSubmit").addEventListener("click", submitTextAdd);
  $("#btnTextAddDelete").addEventListener("click", () => {
    if (!textAddCtx || textAddCtx.mode !== "edit") return;
    const ctx = textAddCtx;
    closeTextAddPanel();
    deleteHighlight(ctx.slot, ctx.record.id);
  });
  $("#btnTextSizeDown").addEventListener("click", () => stepTextSize(-2));
  $("#btnTextSizeUp").addEventListener("click", () => stepTextSize(2));

  // Kéo thả tự do (giống hệt bindAddPanel ở trên) để dời popup ra khỏi chỗ đang gõ nếu cần.
  let dragging = false, startX = 0, startY = 0, startLeft = 0, startTop = 0;
  els.textAddPanelHandle.addEventListener("pointerdown", (e) => {
    dragging = true;
    startX = e.clientX; startY = e.clientY;
    const r = els.textAddPanel.getBoundingClientRect();
    startLeft = r.left; startTop = r.top;
    els.textAddPanelHandle.setPointerCapture(e.pointerId);
  });
  els.textAddPanelHandle.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX, dy = e.clientY - startY;
    const w = els.textAddPanel.offsetWidth, h = els.textAddPanel.offsetHeight;
    const left = Math.min(Math.max(4, startLeft + dx), window.innerWidth - w - 4);
    const top = Math.min(Math.max(4, startTop + dy), window.innerHeight - h - 4);
    els.textAddPanel.style.left = left + "px";
    els.textAddPanel.style.top = top + "px";
  });
  ["pointerup", "pointercancel"].forEach((ev) =>
    els.textAddPanelHandle.addEventListener(ev, () => (dragging = false))
  );
}

// ---------- Bảng "Add" — kéo thả tự do ----------
function openAddPanel() {
  if (!state.activeRange || !state.activeText) return;
  els.addTextOriginal.textContent = state.activeText;
  els.addVocab.value = "";
  els.addGrammar.value = "";
  els.addNote.value = "";
  els.addTranslation.value = "";
  els.addStatus.textContent = "";

  const rect = state.activeRange.getBoundingClientRect();
  const panelW = 340;
  let left = Math.min(Math.max(8, rect.left), window.innerWidth - panelW - 8);
  let top = Math.min(rect.bottom + 10, window.innerHeight - 200);
  els.addPanel.style.left = left + "px";
  els.addPanel.style.top = Math.max(8, top) + "px";

  hideHlToolbar();
  els.addPanel.classList.remove("hidden");
}

function closeAddPanel() { els.addPanel.classList.add("hidden"); }

function bindAddPanel() {
  $("#btnCloseAddPanel").addEventListener("click", closeAddPanel);
  $("#btnAddCancel").addEventListener("click", closeAddPanel);
  $("#btnAddSubmit").addEventListener("click", submitAddNote);

  // Kéo thả tự do (2 chiều) bằng pointer events
  let dragging = false, startX = 0, startY = 0, startLeft = 0, startTop = 0;
  els.addPanelHandle.addEventListener("pointerdown", (e) => {
    dragging = true;
    startX = e.clientX; startY = e.clientY;
    const r = els.addPanel.getBoundingClientRect();
    startLeft = r.left; startTop = r.top;
    els.addPanelHandle.setPointerCapture(e.pointerId);
  });
  els.addPanelHandle.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX, dy = e.clientY - startY;
    const w = els.addPanel.offsetWidth, h = els.addPanel.offsetHeight;
    let left = Math.min(Math.max(4, startLeft + dx), window.innerWidth - w - 4);
    let top = Math.min(Math.max(4, startTop + dy), window.innerHeight - h - 4);
    els.addPanel.style.left = left + "px";
    els.addPanel.style.top = top + "px";
  });
  ["pointerup", "pointercancel"].forEach((ev) =>
    els.addPanelHandle.addEventListener(ev, () => (dragging = false))
  );
}

async function submitAddNote() {
  const localMode = isLocalBook(state.json.book);
  const cfg = localMode ? null : await GH.getConfig();
  if (!localMode && (!cfg || !cfg.owner || !cfg.repo || !cfg.token)) {
    els.addStatus.textContent = "Chưa cấu hình GitHub — mở ☁ ở góc trên để cấu hình trước.";
    return;
  }

  // Ghi thẳng vào mục "Phân tích" (analysis) của ĐÚNG trang JSON đang mở bên pane B —
  // không lưu ra data/notes.json riêng như trước nữa, để hiện ngay lập tức bên khung
  // JSON và dictionary-app quét được luôn (dictionary-app vốn đã đọc field "analysis").
  const j = state.json;
  const page = j.pages[j.pageIdx];
  if (!j.book || !j.chapter || !page) {
    els.addStatus.textContent = 'Chưa mở trang JSON nào bên phải — mở 1 chương trước rồi thêm.';
    return;
  }

  const phrase = (state.activeText || "").trim();
  const explainParts = [];
  if (els.addVocab.value.trim()) explainParts.push(`Từ vựng: ${els.addVocab.value.trim()}`);
  if (els.addGrammar.value.trim()) explainParts.push(`Ngữ pháp: ${els.addGrammar.value.trim()}`);
  if (els.addNote.value.trim()) explainParts.push(`Chú ý: ${els.addNote.value.trim()}`);
  if (els.addTranslation.value.trim()) explainParts.push(`Dịch nghĩa: ${els.addTranslation.value.trim()}`);
  const explain = explainParts.join("\n");
  // Chọn nhẹ chưa 1 từ (không dấu cách) -> coi là "vocab", nhiều từ -> coi là "phrase".
  // Chỉ là mặc định hợp lý ban đầu — muốn đổi loại chính xác hơn thì sửa trực tiếp trong
  // file JSON trên GitHub (app hiện chưa có ô chọn loại khi sửa mục phân tích).
  const type = phrase && !/\s/.test(phrase) ? "vocab" : "phrase";
  const newItem = { type, phrase, explain };

  page.analysis = Array.isArray(page.analysis) ? page.analysis : [];
  page.analysis.push(newItem);

  els.addStatus.textContent = localMode ? "Đang lưu (chỉ trong trình duyệt)…" : "Đang đẩy lên GitHub…";
  $("#btnAddSubmit").disabled = true;
  try {
    const raw = j.raw || { pages: j.pages };
    raw.pages = j.pages;
    if (!localMode) {
      const bcfg = state.toc.bookRepoByName.get(j.book) || GH.bookRepoCfg(cfg);
      const booksPath = cfg.booksPath || "data";
      const relPath = GH.joinPath(booksPath, j.book, `${j.chapter}.json`);
      await GH.putTextFile(bcfg, relPath, JSON.stringify(raw, null, 2),
        `Thêm phân tích '${phrase}' vào ${j.book}/${j.chapter} trang ${page.page ?? j.pageIdx + 1} (từ PDF)`);
    }
    Store.saveChapter(j.book, j.chapter, raw).catch(() => {});
    try {
      wrapRangeNodes(state.activeRange, () => {
        const el = document.createElement("span");
        el.className = "added";
        return el;
      });
    } catch (e) { /* range có thể đã đổi trang, bỏ qua phần đánh dấu trực quan */ }
    window.getSelection().removeAllRanges();
    // Nếu đang xem đúng chế độ có hiện "Phân tích" thì render lại luôn để thấy ngay mục vừa thêm.
    if (!state.json.editing) renderJsonPage();
    els.addStatus.textContent = localMode ? "Đã thêm vào Phân tích ✓ (chỉ lưu trong trình duyệt)" : "Đã thêm vào Phân tích ✓";
    setTimeout(closeAddPanel, 700);
  } catch (e) {
    page.analysis.pop(); // đẩy lỗi thì rút lại mục vừa thêm, tránh lệch giữa hiển thị và GitHub
    els.addStatus.textContent = `Đẩy GitHub lỗi: ${e.message}. Bấm "Thêm" để thử lại.`;
  } finally {
    $("#btnAddSubmit").disabled = false;
  }
}

// ---------- Cấu hình GitHub ----------
function updateGhStatus(connected) {
  els.btnGithubStatus.dataset.connected = connected ? "true" : "false";
}

function bindGithubConfig() {
  els.btnGithubStatus.addEventListener("click", openGithubConfig);
  $("#btnCloseGhConfig").addEventListener("click", closeGithubConfig);
  $("#btnCancelGhConfig").addEventListener("click", closeGithubConfig);
  els.githubOverlay.addEventListener("click", closeGithubConfig);
  $("#btnSaveGhConfig").addEventListener("click", async () => {
    const cfg = {
      owner: $("#cfgOwner").value.trim(),
      repo: $("#cfgRepo").value.trim(),
      dataPrefix: $("#cfgPrefix").value.trim(),
      notesPath: $("#cfgNotesPath").value.trim() || "data/notes.json",
      booksPath: $("#cfgBooksPath").value.trim() || "data",
      pdfPrefix: $("#cfgPdfPath").value.trim() || "pdf",
      highlightsPrefix: $("#cfgHlPath").value.trim() || "highlights",
      branch: $("#cfgBranch").value.trim() || "main",
      token: $("#cfgToken").value.trim(),
      // Repo riêng (thường để PRIVATE) chỉ chứa PDF + data/<sách>/*.json — để trống hết
      // 4 ô dưới nếu vẫn muốn dùng chung 1 repo như cũ (không đổi gì).
      bookOwner: $("#cfgBookOwner").value.trim(),
      bookRepo: $("#cfgBookRepo").value.trim(),
      bookBranch: $("#cfgBookBranch").value.trim(),
      bookPrefix: $("#cfgBookPrefix").value.trim(),
      bookToken: $("#cfgBookToken").value.trim(),
      extraBookRepos: $("#cfgExtraBookRepos").value.trim(),
    };
    if (!cfg.owner || !cfg.repo || !cfg.token) {
      alert("Cần nhập ít nhất username, tên repo và token.");
      return;
    }
    await Store.saveConfig(cfg);
    updateGhStatus(true);
    closeGithubConfig();
  });
}

async function openGithubConfig() {
  const cfg = (await Store.getConfig()) || {};
  $("#cfgOwner").value = cfg.owner || "";
  $("#cfgRepo").value = cfg.repo || "";
  $("#cfgPrefix").value = cfg.dataPrefix || "";
  $("#cfgNotesPath").value = cfg.notesPath || "data/notes.json";
  $("#cfgBooksPath").value = cfg.booksPath || "data";
  $("#cfgPdfPath").value = cfg.pdfPrefix || "pdf";
  $("#cfgHlPath").value = cfg.highlightsPrefix || "highlights";
  $("#cfgBranch").value = cfg.branch || "main";
  $("#cfgToken").value = cfg.token || "";
  $("#cfgBookOwner").value = cfg.bookOwner || "";
  $("#cfgBookRepo").value = cfg.bookRepo || "";
  $("#cfgBookBranch").value = cfg.bookBranch || "";
  $("#cfgBookPrefix").value = cfg.bookPrefix || "";
  $("#cfgBookToken").value = cfg.bookToken || "";
  $("#cfgExtraBookRepos").value = cfg.extraBookRepos || "";
  els.githubOverlay.classList.remove("hidden");
  els.githubConfigPanel.classList.remove("hidden");
}
function closeGithubConfig() {
  els.githubOverlay.classList.add("hidden");
  els.githubConfigPanel.classList.add("hidden");
}

document.addEventListener("DOMContentLoaded", init);
