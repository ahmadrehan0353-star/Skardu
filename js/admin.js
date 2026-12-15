/* ===========================================================
   Admin panel: add, edit and remove tour packages.
   Packages live in the Supabase database set in js/config.js.
   Only emails listed in the database's "admins" table can save.
   =========================================================== */
(function () {
  "use strict";
  const C = SITE_CONFIG;
  const db = window.supabase.createClient(C.supabaseUrl, C.supabaseKey);
  const BUCKET = "package-images";
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const lines = (v) => v.split("\n").map((x) => x.trim()).filter(Boolean);
  const DEFAULT_INCLUDES = ["Private Prado with driver and fuel", "Toll taxes", "Hotel accommodation", "Daily breakfast", "Professional local tour support"];
  const DEFAULT_EXCLUDES = ["Airfare", "Lunch and dinner", "Entrance fees", "Personal expenses"];

  let packages = [];
  let editing = null;          // package being edited (null = new)
  let state = { image: "", places: [], days: [], tiers: [] };

  /* ---------- Small helpers ---------- */
  let toastTimer;
  function toast(msg, err) {
    const t = $("#toast"); t.textContent = msg; t.classList.toggle("err", !!err); t.classList.add("show");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), 3200);
  }
  function show(view) {
    ["login", "list", "edit"].forEach((v) => { $("#view-" + v).hidden = v !== view; });
    window.scrollTo(0, 0);
  }
  const slug = (s) => s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").slice(0, 40) || "package";
  const friendly = (e) => {
    const m = (e && (e.message || e.error_description)) || String(e);
    if (/PGRST116|no\) rows|row-level security|permission|not allowed|403/i.test(m)) return "This account isn't allowed to change packages. Sign in with the owner's email.";
    if (/Invalid login/i.test(m)) return "Email or password is wrong.";
    if (/Failed to fetch|NetworkError/i.test(m)) return "Couldn't reach the server. Check your internet connection.";
    return m;
  };

  /* ---------- Sign in / out ---------- */
  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.submitter || $("#login-form button"); btn.disabled = true;
    const err = $("#login-error"); err.hidden = true;
    const { error } = await db.auth.signInWithPassword({ email: $("#l-email").value.trim(), password: $("#l-pass").value });
    btn.disabled = false;
    if (error) { err.textContent = friendly(error); err.hidden = false; }
  });
  $("#logout").addEventListener("click", () => db.auth.signOut());

  let started = false;
  db.auth.onAuthStateChange((evt, session) => {
    const user = session && session.user;
    $("#logout").hidden = !user; $("#who").hidden = !user;
    $("#who").textContent = user ? user.email : "";
    if (!user) { started = false; show("login"); return; }
    if (!started) { started = true; setTimeout(loadList, 0); }
  });

  /* ---------- List ---------- */
  async function loadList() {
    show("list");
    const box = $("#pkg-rows"); box.innerHTML = `<div class="empty">Loading packages…</div>`;
    const err = $("#list-error"); err.hidden = true;
    const { data: admin } = await db.rpc("is_admin");
    if (admin === false) { err.innerHTML = `You're signed in as <b>${esc($("#who").textContent)}</b>, but this email isn't on the owner list, so you can look but not save changes.`; err.hidden = false; }
    const { data, error } = await db.from("packages").select("*").order("sort").order("created_at");
    if (error) { box.innerHTML = ""; err.textContent = friendly(error); err.hidden = false; return; }
    packages = data;
    if (!data.length) { box.innerHTML = `<div class="card empty">No packages yet. Tap <b>Add new package</b> to create the first one.</div>`; return; }
    box.innerHTML = data.map((p) => {
      const price = (p.tiers && p.tiers[0] && p.tiers[0].price) || "";
      const stops = (p.regions || []).flatMap((r) => r.stops || []);
      return `<article class="pkg-row">
        <div class="thumb" style="background-image:url('${esc(p.image)}')"></div>
        <div>
          <h3>${esc(p.name)}<span class="pill ${p.published ? "on" : "off"}">${p.published ? "On website" : "Hidden"}</span></h3>
          <div class="meta"><span class="price">${esc(price)}</span>${p.duration ? " · " + esc(p.duration) : ""}${stops.length ? " · " + stops.length + " places" : ""}${(p.itinerary || []).length ? " · " + p.itinerary.length + "-day itinerary" : ""}</div>
        </div>
        <div class="acts">
          <button class="btn btn-ghost btn-sm" type="button" data-toggle="${esc(p.id)}">${p.published ? "Hide" : "Show"}</button>
          <button class="btn btn-ghost btn-sm" type="button" data-copy="${esc(p.id)}">Duplicate</button>
          <button class="btn btn-dark btn-sm" type="button" data-edit="${esc(p.id)}">Edit</button>
        </div>
      </article>`;
    }).join("");
  }
  $("#pkg-rows").addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const find = (id) => packages.find((p) => p.id === id);
    if (b.dataset.edit) openEditor(find(b.dataset.edit));
    if (b.dataset.copy) { const p = find(b.dataset.copy); openEditor({ ...p, id: null, name: p.name + " (copy)", published: false }, true); }
    if (b.dataset.toggle) {
      const p = find(b.dataset.toggle); b.disabled = true;
      const { error } = await db.from("packages").update({ published: !p.published }).eq("id", p.id).select().single();
      if (error) { b.disabled = false; toast(friendly(error), true); return; }
      toast(p.published ? "Hidden from the website" : "Now showing on the website"); loadList();
    }
  });
  $("#add-btn").addEventListener("click", () => openEditor(null));
  $$("[data-back]").forEach((b) => b.addEventListener("click", () => { if (confirmLeave()) loadList(); }));

  /* ---------- Editor ---------- */
  let dirty = false;
  const confirmLeave = () => !dirty || window.confirm("Leave without saving your changes?");
  $("#pkg-form").addEventListener("input", () => { dirty = true; });
  window.addEventListener("beforeunload", (e) => { if (dirty && !$("#view-edit").hidden) { e.preventDefault(); e.returnValue = ""; } });

  function openEditor(p, isCopy) {
    editing = p && !isCopy ? p : null;
    const v = p || {};
    $("#edit-title").textContent = editing ? "Edit package" : "New package";
    $("#f-name").value = v.name || "";
    $("#f-subtitle").value = v.subtitle || "";
    $("#f-type").value = v.type || "Private Tour";
    $("#f-duration").value = v.duration || "";
    $("#f-intro").value = v.intro || "";
    const tiers = v.tiers || [];
    $("#f-price").value = tiers[0] ? tiers[0].price : "";
    state.tiers = tiers.slice(1).map((t) => ({ ...t }));
    $("#f-ratenote").value = v.rate_note || "";
    $("#tiers").closest("details").open = state.tiers.length > 0 || !!v.rate_note;
    state.image = v.image || "";
    state.places = (v.regions || []).flatMap((r) => r.stops || []);
    state.days = (v.itinerary || []).map((d) => ({ title: d.title || "", text: d.text || "" }));
    if (!p) state.days = [{ title: "", text: "" }];
    $("#f-includes").value = (v.includes || (p ? [] : DEFAULT_INCLUDES)).join("\n");
    $("#f-excludes").value = (v.excludes || (p ? [] : DEFAULT_EXCLUDES)).join("\n");
    $("#f-notes").value = (v.notes || []).join("\n");
    $("#f-published").checked = v.published !== false;
    $("#f-sort").value = v.sort ?? (packages.length ? Math.max(...packages.map((x) => x.sort || 0)) + 10 : 10);
    $("#delete-btn").hidden = !editing;
    $("#photo-status").textContent = "Big photos are made smaller automatically.";
    drawPhoto(); drawChips(); drawDays(); drawTiers();
    dirty = !!isCopy;
    show("edit");
    if (!editing) $("#f-name").focus();
  }

  /* Photo */
  const siteImages = (() => {
    const all = [];
    const add = (x) => x && x.image && !all.includes(x.image) && all.push(x.image);
    [typeof PACKAGES !== "undefined" && PACKAGES, typeof PLACES !== "undefined" && PLACES, typeof TOURS !== "undefined" && TOURS,
     typeof GALLERY !== "undefined" && GALLERY, typeof HERO_SLIDES !== "undefined" && HERO_SLIDES].forEach((list) => (list || []).forEach(add));
    return all;
  })();
  function drawPhoto() {
    const pv = $("#photo-preview");
    pv.style.backgroundImage = state.image ? `url('${state.image.replace(/'/g, "%27")}')` : "";
    pv.classList.toggle("has", !!state.image);
    $("#gallery").innerHTML = siteImages.map((src) => `<button type="button" data-src="${esc(src)}" class="${src === state.image ? "sel" : ""}" style="background-image:url('${esc(src)}')" aria-label="Use ${esc(src.split("/").pop())}"></button>`).join("");
  }
  $("#gallery").addEventListener("click", (e) => {
    const b = e.target.closest("[data-src]"); if (!b) return;
    state.image = b.dataset.src; dirty = true; drawPhoto();
  });
  $("#photo-file").addEventListener("change", async (e) => {
    const file = e.target.files[0]; e.target.value = ""; if (!file) return;
    const status = $("#photo-status"); status.textContent = "Uploading photo…";
    try {
      const blob = await shrink(file, 1800, 0.84);
      const path = `${Date.now()}-${slug(file.name.replace(/\.[^.]+$/, ""))}.jpg`;
      const { error } = await db.storage.from(BUCKET).upload(path, blob, { contentType: "image/jpeg", upsert: false });
      if (error) throw error;
      state.image = db.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
      dirty = true; drawPhoto(); status.textContent = "Photo uploaded ✓";
    } catch (err) { status.textContent = "Upload failed: " + friendly(err); toast("Photo upload failed", true); }
  });
  function shrink(file, max, quality) {
    return new Promise((resolve, reject) => {
      const img = new Image(); const url = URL.createObjectURL(file);
      img.onload = () => {
        const k = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        c.toBlob((b) => b ? resolve(b) : reject(new Error("Couldn't read this photo")), "image/jpeg", quality);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("This file isn't a photo the browser can open")); };
      img.src = url;
    });
  }

  /* Places (chips) */
  const placeNames = (typeof PLACES !== "undefined" ? PLACES.map((p) => p.name) : []);
  function drawChips() {
    $$(".chip", $("#chips")).forEach((c) => c.remove());
    const input = $("#chip-input");
    state.places.forEach((name, i) => input.insertAdjacentHTML("beforebegin", `<span class="chip">${esc(name)}<button type="button" data-rm="${i}" aria-label="Remove ${esc(name)}">×</button></span>`));
    $("#suggest").innerHTML = placeNames.filter((n) => !state.places.includes(n)).map((n) => `<button type="button" data-add="${esc(n)}">+ ${esc(n)}</button>`).join("");
  }
  function addPlace(name) {
    name = name.trim(); if (!name || state.places.includes(name)) return;
    state.places.push(name); dirty = true; drawChips();
  }
  $("#chip-input").addEventListener("keydown", (e) => {
    const input = e.target;
    if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addPlace(input.value); input.value = ""; }
    else if (e.key === "Backspace" && !input.value && state.places.length) { state.places.pop(); dirty = true; drawChips(); }
  });
  $("#chip-input").addEventListener("blur", (e) => { if (e.target.value.trim()) { addPlace(e.target.value); e.target.value = ""; } });
  $("#chips").addEventListener("click", (e) => {
    const b = e.target.closest("[data-rm]"); if (b) { state.places.splice(+b.dataset.rm, 1); dirty = true; drawChips(); }
    else if (e.target === $("#chips")) $("#chip-input").focus();
  });
  $("#suggest").addEventListener("click", (e) => { const b = e.target.closest("[data-add]"); if (b) addPlace(b.dataset.add); });

  /* Itinerary days */
  function syncDays() {
    $$(".day", $("#days")).forEach((row, i) => {
      state.days[i] = { title: $("[data-k=title]", row).value, text: $("[data-k=text]", row).value };
    });
  }
  function drawDays() {
    $("#days").innerHTML = state.days.map((d, i) => `<div class="day">
      <div class="num">Day ${i + 1}</div>
      <div class="inputs">
        <input type="text" data-k="title" value="${esc(d.title)}" placeholder="e.g. Fly to Skardu, visit Shangrila Lake" aria-label="Day ${i + 1} title">
        <textarea data-k="text" placeholder="What happens this day (optional)" aria-label="Day ${i + 1} details">${esc(d.text)}</textarea>
      </div>
      <div class="tools">
        <button class="icon-btn" type="button" data-move="${i}:-1" aria-label="Move day ${i + 1} up" ${i === 0 ? "disabled" : ""}>↑</button>
        <button class="icon-btn" type="button" data-move="${i}:1" aria-label="Move day ${i + 1} down" ${i === state.days.length - 1 ? "disabled" : ""}>↓</button>
        <button class="icon-btn del" type="button" data-del="${i}" aria-label="Remove day ${i + 1}">✕</button>
      </div>
    </div>`).join("");
  }
  $("#add-day").addEventListener("click", () => {
    syncDays(); state.days.push({ title: "", text: "" }); dirty = true; drawDays();
    const rows = $$(".day input", $("#days")); rows[rows.length - 1].focus();
  });
  $("#days").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return; syncDays();
    if (b.dataset.del) state.days.splice(+b.dataset.del, 1);
    if (b.dataset.move) {
      const [i, d] = b.dataset.move.split(":").map(Number); const j = i + d;
      if (j < 0 || j >= state.days.length) return;
      [state.days[i], state.days[j]] = [state.days[j], state.days[i]];
    }
    dirty = true; drawDays();
  });

  /* Extra price options */
  function syncTiers() { $$(".tier", $("#tiers")).forEach((row, i) => { state.tiers[i] = { name: $("[data-k=name]", row).value, price: $("[data-k=price]", row).value }; }); }
  function drawTiers() {
    $("#tiers").innerHTML = state.tiers.map((t, i) => `<div class="tier">
      <input type="text" data-k="name" value="${esc(t.name)}" placeholder="e.g. Per couple" aria-label="Price option name">
      <input type="text" data-k="price" value="${esc(t.price)}" placeholder="e.g. $1,100" aria-label="Price">
      <button class="icon-btn del" type="button" data-del="${i}" aria-label="Remove price option">✕</button></div>`).join("");
  }
  $("#add-tier").addEventListener("click", () => { syncTiers(); state.tiers.push({ name: "", price: "" }); drawTiers(); });
  $("#tiers").addEventListener("click", (e) => { const b = e.target.closest("[data-del]"); if (b) { syncTiers(); state.tiers.splice(+b.dataset.del, 1); dirty = true; drawTiers(); } });

  /* Save */
  $("#pkg-form").addEventListener("submit", async (e) => {
    e.preventDefault(); syncDays(); syncTiers();
    const name = $("#f-name").value.trim(), price = $("#f-price").value.trim();
    if (!name) { toast("Please give the package a name", true); $("#f-name").focus(); return; }
    if (!price) { toast("Please enter the total cost", true); $("#f-price").focus(); return; }
    const row = {
      name, subtitle: $("#f-subtitle").value.trim(), type: $("#f-type").value.trim(),
      duration: $("#f-duration").value.trim(), intro: $("#f-intro").value.trim(),
      image: state.image,
      tiers: [{ name, price }, ...state.tiers.filter((t) => t.name.trim() || t.price.trim()).map((t) => ({ name: t.name.trim(), price: t.price.trim() }))],
      rate_note: $("#f-ratenote").value.trim(),
      regions: state.places.length ? [{ name: "Places you will visit", stops: state.places }] : [],
      itinerary: state.days.filter((d) => d.title.trim() || d.text.trim()).map((d) => ({ title: d.title.trim(), text: d.text.trim() })),
      includes: lines($("#f-includes").value), excludes: lines($("#f-excludes").value), notes: lines($("#f-notes").value),
      published: $("#f-published").checked, sort: parseInt($("#f-sort").value, 10) || 100
    };
    const btn = $("#save-btn"); btn.disabled = true; btn.textContent = "Saving…";
    let res;
    if (editing) res = await db.from("packages").update(row).eq("id", editing.id).select().single();
    else res = await db.from("packages").insert({ id: `${slug(name)}-${Math.random().toString(36).slice(2, 6)}`, ...row }).select().single();
    btn.disabled = false; btn.textContent = "Save package";
    if (res.error) { toast(friendly(res.error), true); return; }
    dirty = false;
    toast(row.published ? "Saved. It's live on the website ✓" : "Saved (hidden from the website)");
    loadList();
  });

  /* Delete */
  $("#delete-btn").addEventListener("click", async () => {
    if (!editing) return;
    if (!window.confirm(`Delete “${editing.name}” for good? Customers will no longer see it.\n\nTip: use “Hide” on the list instead if you might want it back.`)) return;
    const { data, error } = await db.from("packages").delete().eq("id", editing.id).select();
    if (error || !data.length) { toast(friendly(error || "permission"), true); return; }
    dirty = false; toast("Package deleted"); loadList();
  });

})();
