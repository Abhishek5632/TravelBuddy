/* TravelBuddy shared navbar.
 *
 * Add ONE line to any page, inside <head>:
 *     <script src="navbar.js" defer></script>
 * It removes the page's old navbar (nav.navbar / nav.tb-navbar), inserts this one,
 * and handles login state, dropdowns and the mobile menu by itself.
 */
(function () {
  if (window.__tbNavbar) return;
  window.__tbNavbar = true;

  // ------------------------------------------------------------------
  // Menu definition (edit here to change the navbar everywhere)
  // ------------------------------------------------------------------
  var MENU = [
    { label: "Find Companion", href: "find-companion.html" },
    { label: "Trip Rooms", href: "trip-Rooms.html", icon: "👥" },
    { label: "Add Trip", href: "explore.html", mIcon: "🧭" },
    { label: "AI Planner", href: "trip-planner.html", icon: "✨", badge: "NEW" },
    { label: "Services", items: [
      ["📍", "Local Services", "local-services.html"],
      ["🧑‍🏫", "Local Guides", "guides.html"],
      ["🚕", "Cab Services", "cab.html"],
      ["🎒", "Essentials & Travel Kit", "esssentials.html"]
    ]},
    { label: "Blog", href: "blog.html", mIcon: "📝" }
  ];

  var USER_MENU = [
    ["👤", "My Profile", "profile.html"],
    ["🗂️", "My Trips", "trips.html"],
    ["📝", "My Blogs", "blogs.html"],
    ["⚙️", "Settings", "settings.html"]
  ];

  var DEFAULT_IMG = "https://cdn-icons-png.flaticon.com/512/1077/1077114.png";
  var page = (location.pathname.split("/").pop() || "index.html").toLowerCase();

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function readUser() {
    try { return JSON.parse(localStorage.getItem("user")); } catch (e) { return null; }
  }
  function isActive(href) { return href.toLowerCase() === page; }
  function groupActive(g) { return g.items && g.items.some(function (i) { return isActive(i[2]); }); }

  // ------------------------------------------------------------------
  // CSS (prefixed tbn- so it can't clash with page styles)
  // ------------------------------------------------------------------
  var css = [
    ".tbn,.tbn *,.tbn-drawer,.tbn-drawer *{box-sizing:border-box}",
    /* same look as the Explore / Add Trip page navbar: teal animated gradient, white text */
    ".tbn{position:fixed;top:0;left:0;right:0;height:72px;z-index:10000;font-family:'Poppins',system-ui,sans-serif;background:linear-gradient(135deg,#00BFA6,#00D2A6,#00E3A0);box-shadow:0 6px 25px rgba(0,0,0,.15);animation:tbnGradient 6s infinite alternate ease-in-out}",
    "@keyframes tbnGradient{0%{background:linear-gradient(135deg,#00BFA6,#00D2A6,#00E3A0)}100%{background:linear-gradient(135deg,#00E3A0,#00D2A6,#00BFA6)}}",
    ".tbn a{text-decoration:none}",
    ".tbn-in{max-width:1250px;height:100%;margin:0 auto;padding:0 24px;display:flex;align-items:center;gap:18px}",
    ".tbn-logo{font-weight:700;font-size:1.9rem;color:#fff;white-space:nowrap}",
    ".tbn-links{display:flex;align-items:center;gap:6px;flex:1;justify-content:center}",
    ".tbn-right{display:flex;align-items:center;gap:14px;margin-left:auto}",
    ".tbn-item{position:relative}",
    ".tbn-link{display:flex;align-items:center;gap:6px;padding:8px 12px;border:0;background:none;border-radius:10px;font:500 1rem 'Poppins',sans-serif;color:#fff;cursor:pointer;white-space:nowrap;transition:.25s}",
    ".tbn-link:hover,.tbn-item.open>.tbn-link{opacity:.85;transform:translateY(-2px)}",
    ".tbn-link.active{box-shadow:inset 0 -3px 0 rgba(255,255,255,.95);border-radius:10px 10px 0 0}",
    ".tbn-caret{width:7px;height:7px;border-right:2px solid currentColor;border-bottom:2px solid currentColor;transform:rotate(45deg) translateY(-2px)}",
    ".tbn-badge{font-size:.62rem;font-weight:700;letter-spacing:.4px;color:#5d4300;background:#FDCB6E;padding:2px 7px;border-radius:99px}",
    ".tbn-ai{background:rgba(255,255,255,.2)}",
    ".tbn-panel{display:none;position:absolute;top:100%;left:50%;transform:translateX(-50%);padding-top:10px;min-width:220px}",
    ".tbn-panel.right{left:auto;right:0;transform:none}",
    ".tbn-box{background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 8px 25px rgba(0,0,0,.15)}",
    ".tbn-item.open>.tbn-panel{display:block}",
    "@media(hover:hover){.tbn-item:hover>.tbn-panel{display:block}}",
    ".tbn-dd{display:flex;align-items:center;gap:10px;white-space:nowrap;padding:12px 15px;color:#333;font-weight:500;font-size:.95rem}",
    ".tbn-dd:hover{background:linear-gradient(135deg,#00BFA6,#FDCB6E);color:#fff}",
    ".tbn-dd.active{color:#00897b;font-weight:600}",
    ".tbn-dd.active:hover{color:#fff}",
    ".tbn-dd i{font-style:normal;width:22px;text-align:center}",
    ".tbn-sep{height:1px;background:#eee}",
    ".tbn-sos{display:flex;align-items:center;gap:6px;padding:8px 16px;border-radius:99px;border:0;color:#d32f2f;background:#fff;font:700 .85rem 'Poppins',sans-serif;white-space:nowrap;box-shadow:0 3px 12px rgba(0,0,0,.18);transition:.2s}",
    ".tbn-sos:hover,.tbn-sos.active{background:#d32f2f;color:#fff;transform:translateY(-1px)}",
    ".tbn-login{padding:8px 12px;border-radius:10px;color:#fff;font-weight:600;font-size:.95rem;transition:.25s}",
    ".tbn-login:hover{opacity:.85;transform:translateY(-2px)}",
    ".tbn-signup{padding:9px 20px;border-radius:99px;background:#fff;color:#00897b;font-weight:700;font-size:.92rem;box-shadow:0 3px 12px rgba(0,0,0,.15);transition:.2s}",
    ".tbn-signup:hover{transform:translateY(-1px)}",
    ".tbn-me{display:flex;align-items:center;gap:10px;padding:0;border:0;background:none;cursor:pointer;font:600 .95rem 'Poppins',sans-serif;color:#fff}",
    ".tbn-me img{width:42px;height:42px;border-radius:50%;object-fit:cover;border:2px solid #fff;background:#fff}",
    ".tbn-me span.n{max-width:90px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    ".tbn-burger{display:none;width:42px;height:42px;border:0;background:none;border-radius:10px;cursor:pointer;position:relative}",
    ".tbn-burger span,.tbn-burger::before,.tbn-burger::after{content:'';position:absolute;left:9px;right:9px;height:3px;background:#fff;border-radius:2px;transition:.2s}",
    ".tbn-burger::before{top:13px}.tbn-burger span{top:20px}.tbn-burger::after{top:27px}",
    ".tbn-burger.open::before{top:20px;transform:rotate(45deg)}.tbn-burger.open::after{top:20px;transform:rotate(-45deg)}.tbn-burger.open span{opacity:0}",
    ".tbn-drawer{display:none;position:fixed;top:72px;left:0;right:0;bottom:0;background:#fff;overflow-y:auto;padding:8px 18px 40px;z-index:9999;font-family:'Poppins',system-ui,sans-serif}",
    ".tbn-drawer a{text-decoration:none}",
    ".tbn-drawer.open{display:block}",
    ".tbn-drawer h4{font-size:.72rem;letter-spacing:.8px;text-transform:uppercase;color:#8a9a9a;margin:16px 4px 4px}",
    ".tbn-drawer .tbn-dd{font-size:1rem;padding:13px 12px;color:#00BFA6;font-weight:600;border-bottom:1px solid #eee}",
    ".tbn-drawer .tbn-dd:hover{color:#fff}",
    ".tbn-drawer .tbn-dd.active{color:#00897b}",
    ".tbn-drawer .tbn-badge{margin-left:4px}",
    ".tbn-auth{display:flex;gap:10px;margin-top:18px}",
    ".tbn-auth a{flex:1;text-align:center;padding:12px;border-radius:12px;font-weight:600}",
    ".tbn-auth .a1{border:1.5px solid #00BFA6;color:#00897b}.tbn-auth .a2{background:#00BFA6;color:#fff}",
    "@media(max-width:1200px){.tbn-links,.tbn-right .tbn-login,.tbn-right .tbn-signup,.tbn-right .tbn-item{display:none}.tbn-burger{display:block}.tbn-right{gap:8px}}",
    "@media(max-width:380px){.tbn-logo{font-size:1.5rem}.tbn-sos{padding:7px 11px}}"
  ].join("\n");

  // ------------------------------------------------------------------
  // Markup
  // ------------------------------------------------------------------
  function ddLink(i) {
    return '<a class="tbn-dd' + (isActive(i[2]) ? " active" : "") + '" href="' + esc(i[2]) + '"><i>' + i[0] + "</i>" + esc(i[1]) + "</a>";
  }

  function desktopLinks() {
    return MENU.map(function (g) {
      if (!g.items) {
        return '<div class="tbn-item"><a class="tbn-link' + (isActive(g.href) ? " active" : "") + (g.badge ? " tbn-ai" : "") +
          '" href="' + esc(g.href) + '">' + (g.icon ? g.icon + " " : "") + esc(g.label) +
          (g.badge ? '<span class="tbn-badge">' + esc(g.badge) + "</span>" : "") + "</a></div>";
      }
      return '<div class="tbn-item"><button class="tbn-link' + (groupActive(g) ? " active" : "") +
        '" type="button" aria-haspopup="true" aria-expanded="false">' + esc(g.label) + '<span class="tbn-caret"></span></button>' +
        '<div class="tbn-panel"><div class="tbn-box">' + g.items.map(ddLink).join("") + "</div></div></div>";
    }).join("");
  }

  function userBlock(user) {
    if (!user) {
      return '<a class="tbn-login" href="signin.html">Login</a><a class="tbn-signup" href="signup.html">Sign Up</a>';
    }
    var name = user.firstName || (user.email ? String(user.email).split("@")[0] : "Me");
    return '<div class="tbn-item"><button class="tbn-me" type="button" aria-haspopup="true" aria-expanded="false">' +
      '<img src="' + esc(user.img || DEFAULT_IMG) + '" alt="" onerror="this.src=\'' + DEFAULT_IMG + '\'">' +
      '<span class="n">' + esc(name) + '</span><span class="tbn-caret"></span></button>' +
      '<div class="tbn-panel right"><div class="tbn-box">' + USER_MENU.map(ddLink).join("") +
      '<div class="tbn-sep"></div><a class="tbn-dd" href="#" data-tbn-logout><i>🚪</i>Logout</a></div></div></div>';
  }

  function drawer(user) {
    var out = "";
    MENU.forEach(function (g) {
      if (!g.items) {
        out += '<a class="tbn-dd' + (isActive(g.href) ? " active" : "") + '" href="' + esc(g.href) + '"><i>' + (g.mIcon || g.icon || "🤝") + "</i>" + esc(g.label) +
          (g.badge ? ' <span class="tbn-badge">' + esc(g.badge) + "</span>" : "") + "</a>";
      } else {
        out += "<h4>" + esc(g.label) + "</h4>" + g.items.map(ddLink).join("");
      }
    });
    if (user) {
      out += "<h4>Account</h4>" + USER_MENU.map(ddLink).join("") + '<a class="tbn-dd" href="#" data-tbn-logout><i>🚪</i>Logout</a>';
    } else {
      out += '<div class="tbn-auth"><a class="a1" href="signin.html">Login</a><a class="a2" href="signup.html">Sign Up</a></div>';
    }
    return out;
  }

  function build() {
    var user = readUser();

    document.querySelectorAll("nav.navbar, nav.tb-navbar, .tb-mobile-menu").forEach(function (n) { n.remove(); });

    var st = document.createElement("style");
    st.id = "tbn-css"; st.textContent = css;
    document.head.appendChild(st);

    var nav = document.createElement("nav");
    nav.className = "tbn"; nav.setAttribute("aria-label", "Main");
    nav.innerHTML =
      '<div class="tbn-in">' +
        '<a class="tbn-logo" href="index.html">TravelBuddy</a>' +
        '<div class="tbn-links">' + desktopLinks() + "</div>" +
        '<div class="tbn-right">' +
          '<a class="tbn-sos' + (isActive("safety.html") ? " active" : "") + '" href="safety.html" title="Live location &amp; SOS">🛡️ Safety</a>' +
          userBlock(user) +
          '<button class="tbn-burger" id="tbnBurger" type="button" aria-label="Menu" aria-expanded="false"><span></span></button>' +
        "</div>" +
      "</div>";

    var dr = document.createElement("div");
    dr.className = "tbn-drawer"; dr.id = "tbnDrawer"; dr.innerHTML = drawer(user);

    var root = document.createElement("div");
    root.className = "tbn-root";
    root.appendChild(nav); root.appendChild(dr);
    document.body.insertBefore(root, document.body.firstChild);

    // ---- behaviour ----
    var burger = nav.querySelector("#tbnBurger");
    function closeAll() {
      root.querySelectorAll(".tbn-item.open").forEach(function (i) {
        i.classList.remove("open");
        var b = i.querySelector("button"); if (b) b.setAttribute("aria-expanded", "false");
      });
    }
    function closeDrawer() { dr.classList.remove("open"); burger.classList.remove("open"); burger.setAttribute("aria-expanded", "false"); document.body.style.overflow = ""; }

    root.addEventListener("click", function (e) {
      var btn = e.target.closest(".tbn-item > button");
      if (btn) {
        e.stopPropagation();
        var item = btn.parentNode, was = item.classList.contains("open");
        closeAll();
        if (!was) { item.classList.add("open"); btn.setAttribute("aria-expanded", "true"); }
        return;
      }
      if (e.target.closest("[data-tbn-logout]")) {
        e.preventDefault();
        try { localStorage.removeItem("user"); localStorage.removeItem("token"); } catch (x) {}
        location.href = "index.html";
        return;
      }
      if (e.target.closest(".tbn-drawer a")) closeDrawer();
    });
    burger.addEventListener("click", function () {
      var open = !dr.classList.contains("open");
      closeAll(); dr.classList.toggle("open", open); burger.classList.toggle("open", open);
      burger.setAttribute("aria-expanded", String(open));
      document.body.style.overflow = open ? "hidden" : "";
    });
    document.addEventListener("click", function (e) { if (!root.contains(e.target)) closeAll(); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") { closeAll(); closeDrawer(); } });
    window.addEventListener("resize", function () { if (window.innerWidth > 1200) closeDrawer(); });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", build);
  else build();
})();
