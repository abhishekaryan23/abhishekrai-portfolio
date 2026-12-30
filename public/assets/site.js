/* abhishekrai.dev: small, dependency-free behaviour. */
(function () {
  const root = document.documentElement;

  /* ---------- mobile menu ---------- */
  const menu = document.querySelector(".menu-btn");
  const nav = document.getElementById("nav");
  if (menu && nav) {
    const close = () => { nav.classList.remove("open"); menu.setAttribute("aria-expanded", "false"); menu.textContent = "Menu"; };
    menu.addEventListener("click", () => {
      const open = nav.classList.toggle("open");
      menu.setAttribute("aria-expanded", String(open));
      menu.textContent = open ? "Close" : "Menu";
    });
    nav.addEventListener("click", (e) => { if (e.target.closest("a")) close(); });
    addEventListener("keydown", (e) => { if (e.key === "Escape" && nav.classList.contains("open")) { close(); menu.focus(); } });
  }

  /* ---------- theme ---------- */
  const themeBtn = document.getElementById("theme-btn");
  const isDark = () => root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  const paintBtn = () => { if (themeBtn) themeBtn.textContent = isDark() ? "Light" : "Dark"; };
  paintBtn();
  themeBtn && themeBtn.addEventListener("click", () => {
    root.dataset.theme = isDark() ? "light" : "dark";
    try { localStorage.setItem("site-theme", root.dataset.theme); } catch (e) { /* ignore */ }
    paintBtn(); drawFlow(false);
  });

  /* ---------- reveal on scroll ---------- */
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const items = document.querySelectorAll(".reveal-up");
  if (reduce || !("IntersectionObserver" in window)) items.forEach((el) => el.classList.add("in"));
  else {
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { threshold: 0.12 });
    items.forEach((el) => io.observe(el));
  }

  /* ---------- hero diagram: request to running infrastructure ----------
     Plays once when visible (or shows the end state with reduced motion). */
  const svg = document.getElementById("flow");
  const cap = document.getElementById("flow-cap");
  const NS = "http://www.w3.org/2000/svg";
  const steps = [
    { x: 20, y: 30, t: "Request", s: "a form in the catalog", c: "A team asks for a VM or a Kubernetes cluster from a self-service catalog." },
    { x: 280, y: 30, t: "Policy", s: "approval, quota, lease", c: "Policies decide automatically: who may ask, how much, and for how long." },
    { x: 280, y: 125, t: "Blueprint", s: "infrastructure as code", c: "A versioned blueprint describes exactly what to build, every time." },
    { x: 20, y: 125, t: "Integrations", s: "IPAM, AD, CMDB, Ansible", c: "Workflows register the IP, join the domain, update the CMDB and configure the guest." },
    { x: 20, y: 220, t: "VCF 9", s: "vCenter, NSX, VKS", c: "VCF places it on the right cluster and network, with segmentation built in." },
    { x: 280, y: 220, t: "Ready", s: "minutes, not days", c: "The requester gets a compliant, networked machine. Day-2 actions stay self-service." },
  ];
  function el(tag, a, txt) { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); if (txt) e.textContent = txt; svg.appendChild(e); return e; }
  let played = false, flowTimer = 0, flowCompact = null;
  // Phones get their own layout (one column, text near 1:1), not the wide one scaled down.
  const isCompact = () => svg.getBoundingClientRect().width < 400;
  function drawFlow(animate) {
    if (!svg) return;
    clearInterval(flowTimer);
    svg.innerHTML = "";
    const css = getComputedStyle(root);
    const v = (n) => css.getPropertyValue(n).trim();
    flowCompact = isCompact();
    const W = flowCompact ? 296 : 220, H = flowCompact ? 54 : 64;
    const pos = flowCompact ? steps.map((s, i) => ({ ...s, x: 2, y: 2 + i * (H + 14) })) : steps;
    svg.setAttribute("viewBox", flowCompact ? `0 0 300 ${4 + steps.length * H + (steps.length - 1) * 14}` : "0 0 520 300");
    const links = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5]];
    const center = (s) => [s.x + W / 2, s.y + H / 2];
    const paths = links.map(([a, b]) => {
      const [x1, y1] = center(pos[a]), [x2, y2] = center(pos[b]);
      const d = x1 === x2 ? `M${x1} ${y1 + H / 2} L${x2} ${y2 - H / 2}` : `M${x1 + (x2 > x1 ? W / 2 : -W / 2)} ${y1} L${x2 - (x2 > x1 ? W / 2 : -W / 2)} ${y2}`;
      return el("path", { d, stroke: v("--line2"), "stroke-width": 2, fill: "none" });
    });
    const boxes = pos.map((s) => {
      const r = el("rect", { x: s.x, y: s.y, width: W, height: H, rx: 6, fill: v("--surface"), stroke: v("--line2"), "stroke-width": 1.5 });
      const a = el("text", { x: s.x + 16, y: s.y + (flowCompact ? 23 : 27), "font-size": flowCompact ? 16 : 17, "font-weight": 600, fill: v("--ink") }, s.t);
      const b = el("text", { x: s.x + 16, y: s.y + (flowCompact ? 42 : 48), "font-size": 13, fill: v("--muted") }, s.s);
      return { r, a, b };
    });
    const light = (i) => {
      boxes.forEach((bx, j) => {
        bx.r.setAttribute("stroke", j === i ? v("--accent") : j < i ? v("--good") : v("--line2"));
        bx.r.setAttribute("fill", j === i ? v("--accent-bg") : v("--surface"));
      });
      paths.forEach((p, j) => p.setAttribute("stroke", j < i ? v("--good") : v("--line2")));
      cap.textContent = steps[i].c;
    };
    if (!animate || reduce) { light(steps.length - 1); return; }
    let i = 0;
    light(0);
    flowTimer = setInterval(() => { i++; if (i >= steps.length) { clearInterval(flowTimer); return; } light(i); }, 1700);
  }
  if (svg) {
    drawFlow(false);
    if (!reduce && "IntersectionObserver" in window) {
      const io = new IntersectionObserver((es) => { if (es[0].isIntersecting && !played) { played = true; drawFlow(true); io.disconnect(); } }, { threshold: 0.5 });
      io.observe(svg);
    }
    // crossing the phone breakpoint (rotation, resize) redraws in the other layout
    let rt = 0;
    window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { if (isCompact() !== flowCompact) drawFlow(false); }, 150); });
  }

  /* ---------- course stats (read from the built courses, if available) ---------- */
  [["devops-stats", "/learn/devops/"], ["vcf-stats", "/learn/vcf-automation/"]].forEach(([id, url]) => {
    const t = document.getElementById(id);
    if (!t || location.protocol === "file:") return;
    fetch(url).then((r) => (r.ok ? r.text() : "")).then((html) => {
      if (!html) return;
      const mods = (html.match(/<section data-module="/g) || []).length - 1;
      const slides = (html.match(/<section id="/g) || []).length;
      const qs = (html.match(/class="q" data-answer=/g) || []).length;
      if (mods > 0) t.textContent = `${mods} modules · ${slides} slides · ${qs} practice questions`;
    }).catch(() => {});
  });

  /* ---------- a small secret: seven quick clicks on the logo ---------- */
  const brand = document.querySelector(".brand");
  if (brand) {
    let n = 0, t0 = 0;
    brand.addEventListener("click", () => {
      const now = Date.now(); n = now - t0 < 2500 ? n + 1 : 1; t0 = now;
      if (n < 7) return;
      n = 0;
      let list = [];
      try { list = JSON.parse(localStorage.getItem("arcade:secrets")) || []; } catch (e) { /* ignore */ }
      const isNew = !list.includes("neon");
      if (isNew) { list.push("neon"); try { localStorage.setItem("arcade:secrets", JSON.stringify(list)); } catch (e) { /* ignore */ } }
      const t = document.createElement("a");
      t.className = "toast"; t.href = "/game/street/"; t.setAttribute("role", "status");
      t.textContent = "A neon costume is waiting in Rollback Street";
      document.body.appendChild(t); requestAnimationFrame(() => t.classList.add("in"));
      setTimeout(() => { t.classList.remove("in"); setTimeout(() => t.remove(), 400); }, 4500);
    });
  }

  /* ---------- platform tower: each layer of the platform is a floor ----------
     The panels are plain HTML (they read as a list without JavaScript). Here
     they gain a building of floor tabs beside one panel, and a list toggle. */
  const tower = document.getElementById("tower");
  if (tower) {
    const panels = [...tower.querySelectorAll(".floor-panel")];
    const stage = document.createElement("div"); stage.className = "tw-stage";
    const building = document.createElement("div");
    building.className = "tw-building"; building.setAttribute("role", "tablist");
    building.setAttribute("aria-orientation", "vertical"); building.setAttribute("aria-label", "Platform floors");
    const shaft = document.createElement("div"); shaft.className = "tw-shaft"; shaft.setAttribute("aria-hidden", "true");
    const car = document.createElement("i"); car.className = "tw-car"; shaft.appendChild(car);
    building.appendChild(shaft);
    const tabs = panels.map((p) => {
      const annex = p.hasAttribute("data-annex"), level = p.dataset.level;
      const t = document.createElement("button");
      t.type = "button"; t.className = "floor" + (level === "R" ? " roof" : "") + (annex ? " annex" : "");
      t.id = "fl-" + p.dataset.floor; t.setAttribute("role", "tab"); t.setAttribute("aria-controls", p.id);
      t.innerHTML = '<span class="fl-n"></span><span class="fl-t"></span><span class="fl-w" aria-hidden="true">' + "<i></i>".repeat(annex ? 6 : 5) + "</span>";
      t.querySelector(".fl-n").textContent = annex ? "Annex" : level;
      t.querySelector(".fl-t").textContent = p.dataset.label;
      t.setAttribute("aria-label", (annex ? "Annex" : level === "R" ? "Roof" : level === "G" ? "Ground floor" : "Floor " + level) + ": " + p.dataset.label);
      p.setAttribute("role", "tabpanel"); p.setAttribute("aria-labelledby", t.id); p.tabIndex = 0;
      building.appendChild(t);
      return t;
    });
    // the annex stands beside the two lowest floors
    const main = tabs.filter((t) => !t.classList.contains("annex"));
    tabs.filter((t) => t.classList.contains("annex")).forEach((t) => { t.style.gridRow = (main.length - 1) + " / span 2"; });
    main.forEach((t, i) => { t.style.gridRow = String(i + 1); });
    const ground = document.createElement("i"); ground.className = "tw-ground"; ground.setAttribute("aria-hidden", "true");
    ground.style.gridRow = String(main.length + 1); building.appendChild(ground);
    const left = document.createElement("div");
    left.appendChild(building);
    const hint = document.createElement("p"); hint.className = "tw-hint";
    hint.textContent = matchMedia("(hover: hover)").matches ? "Pick a floor, or use the arrow keys." : "Tap a floor to see what it does.";
    left.appendChild(hint);
    const panelBox = tower.querySelector(".tw-panels");
    panelBox.parentNode.insertBefore(stage, panelBox);
    stage.appendChild(left); stage.appendChild(panelBox);
    tower.classList.add("is-tower");

    const moveCar = (t) => {
      const target = t.classList.contains("annex") ? main[main.length - 1] : t;
      car.style.height = target.offsetHeight + "px";
      car.style.transform = "translateY(" + (target.offsetTop - shaft.offsetTop) + "px)";
    };
    const select = (i, focus) => {
      tabs.forEach((t, j) => { t.setAttribute("aria-selected", String(i === j)); t.tabIndex = i === j ? 0 : -1; panels[j].classList.toggle("on", i === j); });
      moveCar(tabs[i]);
      if (focus) tabs[i].focus();
    };
    let current = Math.max(0, panels.findIndex((p) => p.dataset.floor === "catalog"));
    tabs.forEach((t, i) => t.addEventListener("click", () => { current = i; select(i); }));
    building.addEventListener("keydown", (e) => {
      const k = e.key; let n = current;
      if (k === "ArrowDown" || k === "ArrowRight") n = (current + 1) % tabs.length;
      else if (k === "ArrowUp" || k === "ArrowLeft") n = (current - 1 + tabs.length) % tabs.length;
      else if (k === "Home") n = 0; else if (k === "End") n = tabs.length - 1; else return;
      e.preventDefault(); current = n; select(n, true);
    });
    select(current);
    addEventListener("resize", () => moveCar(tabs[current]));

    // floors go up from the ground when the tower first comes into view
    const build = () => {
      if (reduce) { tower.classList.add("built"); return; }
      main.slice().reverse().concat(tabs.filter((t) => t.classList.contains("annex"))).forEach((t, i) => { t.style.transitionDelay = i * 70 + "ms"; });
      tower.classList.add("built");
      setTimeout(() => tabs.forEach((t) => { t.style.transitionDelay = ""; }), 1200);
    };
    if (reduce || !("IntersectionObserver" in window)) build();
    else { const io = new IntersectionObserver((es) => { if (es[0].isIntersecting) { build(); io.disconnect(); } }, { threshold: 0.25 }); io.observe(building); }

    const toggle = document.getElementById("tower-toggle");
    if (toggle) {
      toggle.hidden = false;
      toggle.addEventListener("click", () => {
        const list = tower.classList.toggle("list");
        toggle.textContent = list ? "Show as a tower" : "Show as a list";
        if (!list) requestAnimationFrame(() => moveCar(tabs[current]));
      });
    }
  }

  /* ---------- contact: a self-service catalog request ----------
     Still one email through the Worker at /functions/submit-contact: the
     catalog item and option are written at the top of the message. */
  const form = document.getElementById("contact-form");
  if (form) {
    const fb = document.getElementById("form-feedback");
    const btn = document.getElementById("submit-btn");
    const again = document.getElementById("req-new");
    const body = document.getElementById("req-body");
    const state = document.getElementById("req-state");
    const chips = document.getElementById("opt-chips");
    const optQ = document.getElementById("opt-q");
    const ITEMS = {
      vcf: { t: "VCF Automation", slug: "vcf-automation", key: "stage", q: "What stage is it at?", o: ["Planning", "Lab or proof of concept", "In production"], ph: "For example: self-service Kubernetes on VCF 9 for 40 teams" },
      ai: { t: "Private AI", slug: "private-ai", key: "use_case", q: "What should it do?", o: ["Speech", "Images", "Agents and MCP", "Something else"], ph: "For example: dictation that never leaves our laptops" },
      role: { t: "A role or project", slug: "role-or-project", key: "type", q: "What kind?", o: ["Full-time", "Contract", "Advisory"], ph: "The role, the team and where it is based" },
      other: { t: "Something else", slug: "something-else", key: "topic", q: "What about?", o: ["A course", "One of my projects", "Just saying hello"], ph: "What is on your mind?" },
    };
    const say = (msg, kind) => { fb.textContent = msg; fb.className = "feedback " + (kind || ""); };
    const setState = (txt, kind) => { state.textContent = txt; state.className = "req-state " + (kind || ""); };
    const item = () => ITEMS[(form.querySelector('input[name="item"]:checked') || {}).value] || ITEMS.vcf;
    const opt = () => (form.querySelector('input[name="opt"]:checked') || {}).value || "";
    const span = (cls, txt) => { const s = document.createElement("span"); s.className = cls; s.textContent = txt; return s; };
    const slug = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const quote = (t) => JSON.stringify(t);
    let busy = false;

    function preview() {
      if (busy) return;
      const it = item(), name = form.name.value.trim(), email = form.email.value.trim(), notes = form.message.value.trim();
      const rows = [
        ["kind", "CatalogRequest"], ["item", it.slug], [it.key, slug(opt()) || "-"],
        ["requester", name ? quote(name) : "-"], ["reply_to", email ? quote(email) : "-"],
        ["notes", notes ? notes.length + " characters" : "-"], ["approval", "auto"],
      ];
      body.textContent = "";
      rows.forEach(([k, v]) => { body.appendChild(span("k", k + ": ")); body.appendChild(span("v", v)); body.appendChild(document.createTextNode("\n")); });
      setState("draft");
    }
    function renderOptions() {
      const it = item(), keep = opt();
      optQ.textContent = it.q;
      chips.textContent = "";
      it.o.forEach((o, i) => {
        const l = document.createElement("label"); l.className = "chip";
        const r = document.createElement("input"); r.type = "radio"; r.name = "opt"; r.value = o;
        r.checked = keep ? o === keep : i === 0;
        l.appendChild(r); l.appendChild(span("", o)); chips.appendChild(l);
      });
      if (!chips.querySelector("input:checked")) chips.querySelector("input").checked = true;
      form.message.placeholder = it.ph;
    }
    form.addEventListener("change", (e) => { if (e.target.name === "item") renderOptions(); preview(); });
    form.addEventListener("input", preview);
    renderOptions(); preview();

    const wait = (ms) => new Promise((r) => setTimeout(r, reduce ? 0 : ms));
    function logLine(status, text) {
      const l = document.createElement("span"); l.className = "line";
      const tag = span(status === "ok" ? "ok" : status === "err" ? "err" : "busy", status === "ok" ? "[ ok ] " : status === "err" ? "[fail] " : "[ .. ] ");
      l.appendChild(tag); l.appendChild(document.createTextNode(text)); body.appendChild(l);
      return { done(st, t2) { tag.className = st; tag.textContent = st === "ok" ? "[ ok ] " : "[fail] "; if (t2) l.lastChild.textContent = t2; } };
    }

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (busy || form._honeypot.value) return;
      const it = item(), choice = opt();
      const name = form.name.value.trim(), email = form.email.value.trim(), notes = form.message.value.trim();
      if (!name || !/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email)) { say("Please add your name and a valid email, so I can reply.", "err"); (name ? form.email : form.name).focus(); return; }
      const message = "Catalog request: " + it.t + "\n" + it.q + " " + choice + "\n\n" + (notes || "(no notes)");
      busy = true; btn.disabled = true; btn.textContent = "Provisioning...";
      say(""); setState("provisioning", "busy"); body.textContent = "";
      const send = fetch("/functions/submit-contact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, email, message }) })
        .then((r) => { if (!r.ok) throw Object.assign(new Error("send failed"), { status: r.status }); return true; });
      send.catch(() => {}); // handled below; avoids an unhandled rejection while the log plays
      let step = logLine("busy", "Validate inputs"); await wait(380); step.done("ok", "Validate inputs: item, option, requester");
      step = logLine("busy", "Policy check"); await wait(420); step.done("ok", "Policy check: approved automatically");
      step = logLine("busy", "Route to Abhishek's inbox");
      let ok = false, limited = false;
      try { await Promise.all([send, wait(520)]); ok = true; } catch (err) { limited = err.status === 429; }
      if (ok) {
        step.done("ok", "Routed to Abhishek's inbox");
        await wait(300);
        logLine("ok", "Ready: the reply will come to " + email);
        setState("delivered", "ok");
        say("Request delivered. I will reply by email.", "ok");
        btn.textContent = "Delivered";
        again.hidden = false;
      } else if (limited) {
        step.done("err", "Route to inbox: too many requests from this address in the last hour");
        setState("not sent", "err");
        say("I already have several requests from you, so this one was not sent. Try again in an hour, or email abhishek@abhishekrai.dev.", "err");
        btn.disabled = false; btn.textContent = "Try again"; busy = false;
      } else {
        step.done("err", "Route to inbox: the mail service did not answer");
        logLine("err", "Fallback: email abhishek@abhishekrai.dev directly");
        setState("failed", "err");
        say("Sorry, that did not send. Please email abhishek@abhishekrai.dev directly.", "err");
        btn.disabled = false; btn.textContent = "Try again"; busy = false;
      }
    });
    again.addEventListener("click", () => {
      const name = form.name.value, email = form.email.value;
      form.reset(); form.name.value = name; form.email.value = email; busy = false; btn.disabled = false; btn.textContent = "Submit request";
      again.hidden = true; say(""); renderOptions(); preview();
    });
  }
})();
