(function () {
  function connectJob(jobId) {
    if (!jobId) return;
    var strip = document.getElementById("job-strip");
    if (!strip) return;
    var line = strip.querySelector("[data-job-line]");
    var meta = strip.querySelector("[data-job-meta]");
    var src = new EventSource("/api/jobs/" + encodeURIComponent(jobId) + "/events");
    src.onmessage = function (ev) {
      try {
        var data = JSON.parse(ev.data);
      } catch (e) {
        return;
      }
      if (data.kind === "answer") {
        var stream = document.getElementById("ask-stream");
        if (stream) {
          stream.hidden = false;
          var q = stream.querySelector("[data-ask-q]");
          var t = stream.querySelector("[data-ask-text]");
          var c = stream.querySelector("[data-ask-cite]");
          if (q) q.textContent = data.question || "";
          if (t) t.textContent = data.refused ? ("Refused" + (data.reason ? ": " + data.reason : "")) : (data.text || "");
          if (c) {
            c.innerHTML = "";
            (data.citations || []).forEach(function (uri) {
              var li = document.createElement("li");
              li.className = "meta";
              li.textContent = uri;
              c.appendChild(li);
            });
          }
        }
      }
      if (data.kind === "eof") {
        src.close();
        if (data.status === "done" || data.status === "error") {
          if (document.getElementById("job-result")) refreshJobRegion();
          else window.setTimeout(function () { window.location.reload(); }, 400);
        }
        return;
      }
      strip.classList.remove("idle");
      if (line && data.line) line.textContent = data.line;
      else if (line && data.title) {
        line.textContent = data.title + (data.detail ? " · " + data.detail : "");
      } else if (line && data.text) line.textContent = data.text;
      if (meta) {
        var bits = [];
        if (data.kind) bits.push(data.kind);
        if (typeof data.done === "number") {
          bits.push(data.done + "/" + (data.total || "?"));
        }
        if (data.status) bits.push(data.status);
        meta.textContent = bits.join(" · ");
      }
    };
    src.onerror = function () {
      /* browser retries; leave strip as-is */
    };
  }

  document.addEventListener("click", function (ev) {
    var btn = ev.target.closest("[data-checks]");
    if (!btn) return;
    var actions = btn.closest(".check-actions");
    if (!actions) return;
    var group = actions.nextElementSibling;
    if (!group || !group.classList.contains("checks")) return;
    var on = btn.getAttribute("data-checks") === "all";
    group.querySelectorAll('input[type="checkbox"]:not(:disabled)').forEach(function (box) {
      box.checked = on;
    });
  });

  function refreshJobRegion() {
    fetch(window.location.href, { headers: { Accept: "text/html" } })
      .then(function (resp) { return resp.text(); })
      .then(function (html) {
        var doc = new DOMParser().parseFromString(html, "text/html");
        var next = doc.getElementById("job-result");
        var cur = document.getElementById("job-result");
        if (next && cur) cur.replaceWith(next);
        var strip = doc.getElementById("job-strip");
        var curStrip = document.getElementById("job-strip");
        if (strip && curStrip) curStrip.replaceWith(strip);
        ["spec", "question", "posting"].forEach(function (name) {
          var live = document.querySelector("textarea[name='" + name + "']");
          var fresh = doc.querySelector("textarea[name='" + name + "']");
          if (live && fresh && !live.value.trim()) live.value = fresh.value;
        });
        document.querySelectorAll("form button").forEach(function (live) {
          var label = (live.textContent || "").trim();
          var fresh = null;
          doc.querySelectorAll("form button").forEach(function (btn) {
            if ((btn.textContent || "").trim() === label) fresh = btn;
          });
          if (fresh) live.disabled = fresh.disabled;
        });
      })
      .catch(function () { window.location.reload(); });
  }

  document.addEventListener("keydown", function (ev) {
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    var tag = (ev.target && ev.target.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select" || ev.target.isContentEditable) return;
    var key = (ev.key || "").toLowerCase();
    if (!key || key.length !== 1) return;
    var target = document.querySelector("[data-key='" + key + "']");
    if (!target) return;
    ev.preventDefault();
    target.click();
  });

  document.addEventListener("click", function (ev) {
    var btn = ev.target.closest("[data-copy]");
    if (!btn) return;
    var node = document.getElementById(btn.getAttribute("data-copy"));
    if (!node) return;
    var text = node.textContent || "";
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(function () {});
    }
  });

  document.addEventListener("DOMContentLoaded", function () {
    if (window.htmx) {
      htmx.config.withCredentials = true;
    }
    var root = document.body;
    var jobId = root.getAttribute("data-job-id");
    if (jobId) connectJob(jobId);
    var meta = document.querySelector('meta[name="csrf-token"]');
    var token = meta ? meta.getAttribute("content") : "";
    function csrfField(form) {
      var field = form.querySelector("input[name=csrf_token]");
      if (!field) {
        field = document.createElement("input");
        field.type = "hidden";
        field.name = "csrf_token";
        form.appendChild(field);
      }
      return field;
    }
  document.addEventListener(
    "submit",
    function (ev) {
      var form = ev.target;
      if (!form || form.method.toLowerCase() !== "post") return;
      var meta = document.querySelector('meta[name="csrf-token"]');
      var token = meta ? meta.getAttribute("content") : "";
      if (token) csrfField(form).value = token;
    },
    true
  );
    if (token) {
      document.querySelectorAll("form[method='post'], form[method='POST']").forEach(function (form) {
        csrfField(form).value = token;
      });
    }
  });
})();

(function () {
  var form = document.querySelector("[data-bulk]");
  if (!form) return;
  var boxes = Array.prototype.slice.call(document.querySelectorAll("[data-pick]"));
  var all = form.querySelector("[data-pick-all]");
  var counts = document.querySelectorAll("[data-pick-count]");
  var buttons = document.querySelectorAll("[data-needs-pick]");
  function sync() {
    var n = boxes.filter(function (b) { return b.checked; }).length;
    counts.forEach(function (c) { c.textContent = n + " selected"; });
    buttons.forEach(function (b) { b.disabled = n === 0; });
    if (all) all.checked = n > 0 && n === boxes.length;
  }
  boxes.forEach(function (b) { b.addEventListener("change", sync); });
  if (all) all.addEventListener("change", function () {
    boxes.forEach(function (b) { b.checked = all.checked; });
    sync();
  });
  sync();
})();
