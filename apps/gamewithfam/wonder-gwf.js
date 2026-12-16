/* GameWithFam deep-link auto-join: ?code=ABCD (or ?room=ABCD) joins the party
 * room instead of only pre-filling the field. Purely additive: it drives the
 * app's own join UI (input[placeholder="----"] + CONNECT button) through
 * native events, and gives up silently if the UI never appears. */
(function () {
  "use strict";
  var params;
  try { params = new URLSearchParams(location.search); } catch (e) { return; }
  var code = (params.get("code") || params.get("room") || "").trim().toUpperCase().slice(0, 4);
  if (!/^[A-Z0-9]{4}$/.test(code)) return;
  if (params.get("bot") === "true") return; // the app's own bot deep link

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

  var deadline = Date.now() + 20000;
  var timer = setInterval(function () {
    var done = false;
    try { done = tryJoin(); } catch (e) { done = true; }
    if (done || Date.now() > deadline) clearInterval(timer);
  }, 400);
})();
