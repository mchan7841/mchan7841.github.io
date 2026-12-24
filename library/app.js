(() => {
  const $ = (id) => document.getElementById(id);
  const V = window.LIBRARY_VAULT;
  const SPEEDS = [1, 1.25, 1.5, 1.75, 2, 0.75];
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const store = {
    get(k, fallback) { try { const v = localStorage.getItem(k); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };

  let key = null;
  let catalog = { books: [] };
  let current = null; // { book, index }
  let objectUrl = null;
  let saveTimer = 0;
  const audio = $("audio");

  async function deriveKey(password) {
    const base = await crypto.subtle.importKey("raw", enc.encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: unb64(V.salt), iterations: V.iterations, hash: "SHA-256" },
      base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  }

  async function decrypt(blob) {
    return crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(blob.iv) }, key, blob.data instanceof Uint8Array ? blob.data : unb64(blob.data));
  }

  async function unlock(password) {
    key = await deriveKey(password);
    const plain = await decrypt(V.catalog); // throws on wrong password (GCM tag mismatch)
    catalog = JSON.parse(dec.decode(plain));
  }

  function show(view) {
    for (const id of ["lock", "shelf", "book"]) $(id).hidden = id !== view;
  }

  const fmt = (s) => {
    if (!isFinite(s)) return "0:00";
    s = Math.max(0, Math.floor(s));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
  };

  function paintCover(el, book) {
    el.style.backgroundImage = "";
    el.replaceChildren();
    el.classList.toggle("monke", !book.cover && book.id === "once-upon-a-monke");
    if (book.cover) {
      el.style.backgroundImage = `url("${book.cover}")`;
    } else if (book.id !== "once-upon-a-monke") {
      const title = document.createElement("span");
      title.className = "cover-title";
      title.lang = "en";
      title.textContent = book.title;
      el.append(title);
    }
  }

  function renderShelf() {
    const list = $("books");
    list.replaceChildren();
    $("empty").hidden = catalog.books.length > 0;
    for (const book of catalog.books) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      const cover = document.createElement("div");
      cover.className = "cover";
      paintCover(cover, book);
      const title = document.createElement("div");
      title.className = "book-title";
      title.textContent = book.title;
      const meta = document.createElement("div");
      meta.className = "book-meta";
      const n = book.chapters.length;
      meta.textContent = `${n} ${n === 1 ? "chapter" : "chapters"}`;
      btn.append(cover, title, meta);
      btn.addEventListener("click", () => openBook(book));
      li.append(btn);
      list.append(li);
    }
    show("shelf");
  }

  let openBookRef = null;
  function openBook(book) {
    openBookRef = book;
    $("book-title").textContent = book.title;
    $("book-sub").textContent = book.subtitle || "";
    paintCover($("cover"), book);
    const list = $("chapters");
    list.replaceChildren();
    book.chapters.forEach((ch, i) => {
      const li = document.createElement("li");
      if (current && current.book === book && current.index === i) li.className = "current";
      const btn = document.createElement("button");
      btn.type = "button";
      const n = document.createElement("span"); n.className = "n"; n.textContent = i + 1;
      const t = document.createElement("span"); t.textContent = ch.title;
      const d = document.createElement("span"); d.className = "d";
      const pos = store.get(posKey(ch), 0);
      d.textContent = pos > 5 && ch.duration ? `${fmt(pos)} / ${fmt(ch.duration)}` : fmt(ch.duration);
      btn.append(n, t, d);
      btn.addEventListener("click", () => playChapter(book, i, true));
      li.append(btn);
      list.append(li);
    });
    show("book");
    window.scrollTo(0, 0);
  }

  const posKey = (ch) => `library.pos.${ch.id}`;

  async function playChapter(book, index, autoplay, startAt) {
    const ch = book.chapters[index];
    if (!ch) return;
    current = { book, index };
    $("player-error").hidden = true;
    $("player").hidden = false;
    $("now-book").textContent = book.title;
    $("now-chapter").textContent = ch.title;
    try {
      const res = await fetch(ch.src);
      if (!res.ok) throw new Error("fetch");
      const data = new Uint8Array(await res.arrayBuffer());
      const plain = await decrypt({ iv: ch.iv, data });
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(new Blob([plain], { type: ch.type || "audio/mp4" }));
      audio.src = objectUrl;
      const resume = startAt ?? store.get(posKey(ch), 0);
      audio.addEventListener("loadedmetadata", () => {
        if (resume > 0 && resume < audio.duration - 5) audio.currentTime = resume;
        if (autoplay) audio.play().catch(() => {});
      }, { once: true });
      audio.playbackRate = store.get("library.speed", 1);
      if ("mediaSession" in navigator) {
        navigator.mediaSession.metadata = new MediaMetadata({ title: ch.title, artist: book.subtitle || "", album: book.title });
      }
      store.set("library.last", { book: book.id, index });
      if (openBookRef === book && !$("book").hidden) openBook(book);
    } catch {
      $("player-error").textContent = "Couldn't load this chapter.";
      $("player-error").hidden = false;
    }
  }

  function savePos() {
    if (!current || !isFinite(audio.currentTime)) return;
    const ch = current.book.chapters[current.index];
    store.set(posKey(ch), audio.ended ? 0 : audio.currentTime);
  }

  function setSpeed(rate) {
    audio.playbackRate = rate;
    store.set("library.speed", rate);
    $("speed").textContent = `${rate}×`;
  }

  $("unlock-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("unlock-btn");
    btn.disabled = true;
    $("lock-error").hidden = true;
    try {
      await unlock($("password").value);
      $("password").value = "";
      renderShelf();
      restoreLast();
    } catch {
      $("lock-error").hidden = false;
      $("password").select();
    } finally {
      btn.disabled = false;
    }
  });

  function restoreLast() {
    const last = store.get("library.last", null);
    if (!last) return;
    const book = catalog.books.find((b) => b.id === last.book);
    if (book && book.chapters[last.index]) playChapter(book, last.index, false);
  }

  $("lock-btn").addEventListener("click", () => { savePos(); location.reload(); });
  $("back-btn").addEventListener("click", renderShelf);
  $("play").addEventListener("click", () => { if (!audio.src) return; audio.paused ? audio.play() : audio.pause(); });
  $("back15").addEventListener("click", () => { audio.currentTime = Math.max(0, audio.currentTime - 15); });
  $("fwd15").addEventListener("click", () => { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 15); });
  $("prev").addEventListener("click", () => {
    if (!current) return;
    if (audio.currentTime > 5 || current.index === 0) audio.currentTime = 0;
    else playChapter(current.book, current.index - 1, true, 0);
  });
  $("next").addEventListener("click", () => {
    if (current && current.index < current.book.chapters.length - 1) playChapter(current.book, current.index + 1, true, 0);
  });
  $("speed").addEventListener("click", () => {
    const i = SPEEDS.indexOf(store.get("library.speed", 1));
    setSpeed(SPEEDS[(i + 1) % SPEEDS.length]);
  });

  let seeking = false;
  $("seek").addEventListener("input", () => { seeking = true; if (audio.duration) $("t-cur").textContent = fmt(($("seek").value / 1000) * audio.duration); });
  $("seek").addEventListener("change", () => { if (audio.duration) audio.currentTime = ($("seek").value / 1000) * audio.duration; seeking = false; savePos(); });

  audio.addEventListener("play", () => { $("play").classList.add("playing"); $("play").setAttribute("aria-label", "Pause"); });
  audio.addEventListener("pause", () => { $("play").classList.remove("playing"); $("play").setAttribute("aria-label", "Play"); savePos(); });
  audio.addEventListener("timeupdate", () => {
    $("t-cur").textContent = fmt(audio.currentTime);
    $("t-dur").textContent = fmt(audio.duration);
    if (!seeking && audio.duration) $("seek").value = Math.round((audio.currentTime / audio.duration) * 1000);
    const now = Date.now();
    if (now - saveTimer > 5000) { saveTimer = now; savePos(); }
  });
  audio.addEventListener("ended", () => {
    savePos();
    if (current && current.index < current.book.chapters.length - 1) playChapter(current.book, current.index + 1, true, 0);
  });
  window.addEventListener("pagehide", savePos);

  if ("mediaSession" in navigator) {
    const ms = navigator.mediaSession;
    ms.setActionHandler("play", () => audio.play());
    ms.setActionHandler("pause", () => audio.pause());
    ms.setActionHandler("seekbackward", () => { audio.currentTime -= 15; });
    ms.setActionHandler("seekforward", () => { audio.currentTime += 15; });
    ms.setActionHandler("previoustrack", () => $("prev").click());
    ms.setActionHandler("nexttrack", () => $("next").click());
  }

  $("speed").textContent = `${store.get("library.speed", 1)}×`;
  if (!V || !V.catalog) {
    $("lock").hidden = false;
    $("lock-error").textContent = "The library isn't ready yet.";
    $("lock-error").hidden = false;
  } else {
    show("lock");
  }
})();
