/* GameWithFam deep-link auto-join: ?code=ABCD (or ?room=ABCD) joins the party
 * room instead of only pre-filling the field. Purely additive: it drives the
 * app's own join UI (input[placeholder="----"] + CONNECT button) through
 * native events, and gives up silently if the UI never appears. */
(function () {
  "use strict";
  var params;
  try { params = new URLSearchParams(location.search); } catch (e) { return; }
  var code = (params.get("code") || params.get("room") || "").trim().toUpperCase().slice(0, 4);
  var auto = /^[A-Z0-9]{4}$/.test(code) && params.get("bot") !== "true";

  var clicked = false;

  function tryJoin() {
    if (clicked) return true;
    var input = document.querySelector('input[placeholder="----"]');
    if (!input) return false;
    var buttons = [].slice.call(document.querySelectorAll("button"));
    var connect = buttons.find(function (b) { return (b.textContent || "").trim().toUpperCase() === "CONNECT" && !b.disabled; });
    // The button stays disabled until React sees 4 characters, so fill first,
    // then look for it again on the next pass.
    if (input.value !== code) {
      var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(input, code);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return false;
    }
    if (!connect) return false;
    clicked = true;
    connect.click();
    return true;
  }

  function ensureInvite() {
    var input = document.querySelector('input[placeholder="----"]');
    if (!input || document.getElementById("gwf-invite")) return;
    var btn = document.createElement("button");
    btn.id = "gwf-invite";
    btn.type = "button";
    btn.textContent = "Copy invite";
    btn.style.cssText = "margin-left:8px;padding:10px 12px;border-radius:10px;border:1px solid #fff3;background:#24143d;color:#fff;font:inherit;";
    btn.addEventListener("click", function () {
      var codeNow = (input.value || "").trim().toUpperCase();
      if (!/^[A-Z0-9]{4}$/.test(codeNow)) {
        btn.textContent = "Enter code first";
        setTimeout(function () { btn.textContent = "Copy invite"; }, 1600);
        return;
      }
      var u = new URL(location.href);
      u.searchParams.set("room", codeNow);
      var done = function (label) {
        btn.textContent = label;
        setTimeout(function () { btn.textContent = "Copy invite"; }, 1600);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(u.toString()).then(
          function () { done("Copied"); },
          function () { done("Copy failed"); }
        );
      } else {
        done("Copy failed");
      }
    });
    input.insertAdjacentElement("afterend", btn);
  }

  var deadline = Date.now() + 20000;
  var timer = setInterval(function () {
    var done = !auto;
    if (auto) { try { done = tryJoin(); } catch (e) { done = true; } }
    try { ensureInvite(); } catch (e) {}
    if (done && document.getElementById("gwf-invite")) clearInterval(timer);
    else if (Date.now() > deadline && document.getElementById("gwf-invite")) clearInterval(timer);
    else if (Date.now() > deadline + 40000) clearInterval(timer);
  }, 400);
})();
