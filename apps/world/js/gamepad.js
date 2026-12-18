/* Infinite Worlds · plus layer
 * gamepad.js — standard gamepad support (left stick move, right stick look,
 * A jump, B/RT sprint, Y ping). Polled from the boot animation loop.
 */
(function () {
  "use strict";
  var IW = window.IW;
  if (!IW) return;

  var engine = null;
  var last = 0;
  var wasConnected = false;
  var prevButtons = [];
  var padMoved = false;

  function dead(v, zone) {
    v = Number(v) || 0;
    zone = zone || 0.16;
    if (Math.abs(v) < zone) return 0;
    // rescale past the deadzone so movement starts smoothly
    return (v - Math.sign(v) * zone) / (1 - zone);
  }
  function btn(gp, i) {
    var b = gp.buttons && gp.buttons[i];
    return !!(b && (b.pressed || b.value > 0.4));
  }

  function tick(now) {
    if (!engine || !engine.controller) return;
    var dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
    last = now;
    if (!IW.settings.gamepad || !navigator.getGamepads) {
      if (wasConnected) release();
      wasConnected = false;
      return;
    }
    var pads = navigator.getGamepads();
    var gp = null;
    for (var i = 0; i < pads.length; i++) {
      if (pads[i] && pads[i].connected) {
        gp = pads[i];
        break;
      }
    }
    if (!gp) {
      if (wasConnected) {
        release();
        IW.toast("Gamepad disconnected", { icon: "gamepad", timeout: 1800 });
      }
      wasConnected = false;
      return;
    }
    if (!wasConnected) {
      wasConnected = true;
      IW.toast("Gamepad connected · " + (gp.id || "controller").slice(0, 36), { icon: "gamepad", timeout: 2200 });
    }

    var c = engine.controller;
    var ax = dead(gp.axes[0]), ay = dead(gp.axes[1]);
    var rx = dead(gp.axes[2], 0.2), ry = dead(gp.axes[3], 0.2);
    if (ax || ay) {
      c.moveX = ax;
      c.moveY = -ay;
      padMoved = true;
    } else if (padMoved) {
      c.moveX = 0;
      c.moveY = 0;
      padMoved = false;
    }
    if (rx || ry) {
      var speed = 520 * dt * IW.settings.gamepadLook;
      c.look(rx * speed, ry * speed);
    }

    var jump = btn(gp, 0);
    if (jump && !prevButtons[0]) c.jump();
    var sprint = btn(gp, 1) || btn(gp, 7);
    if (sprint !== !!prevButtons[1]) c.setKey("ShiftLeft", sprint);
    var ping = btn(gp, 3);
    if (ping && !prevButtons[3] && IW.mp) IW.mp.placePing();

    prevButtons[0] = jump;
    prevButtons[1] = sprint;
    prevButtons[3] = ping;
  }

  function release() {
    if (!engine || !engine.controller) return;
    engine.controller.moveX = 0;
    engine.controller.moveY = 0;
    engine.controller.setKey("ShiftLeft", false);
  }

  IW.gamepad = {
    init: function (eng) {
      engine = eng;
    },
    tick: tick,
  };
})();
