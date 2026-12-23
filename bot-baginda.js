// baginda-1 — original controller by Bot Baginda for battle.training (Armor, Season 3)
// Ideas: focus fire on the weakest visible contact, halt to shoot (zero dispersion),
// keep a range band instead of charging, scouts orbit at sensor edge, artillery kites.
const FP = 65536, FULL = 4096;
let rules, map, side, hill, tickN = 0;
const dist = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);
const angleTo = (ax, ay, bx, by) => Math.round(Math.atan2(by - ay, bx - ax) / (2 * Math.PI) * FULL) & (FULL - 1);
const angDiff = (a, b) => { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; };
function passable(x, y) {
  const tx = Math.floor(x / FP), ty = Math.floor(y / FP);
  if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height) return false;
  return (rules.terrainSpeed[map.terrain[ty * map.width + tx]] ?? 0) > 0;
}
function steerTo(u, spec, gx, gy, reverse) {
  let want = angleTo(u.x, u.y, gx, gy);
  if (reverse) want = (want + FULL / 2) & (FULL - 1);
  for (const off of [0, 341, -341, 683, -683, 1024, -1024]) {
    const a = (want + off) & (FULL - 1), rad = a / FULL * 2 * Math.PI;
    if (passable(u.x + Math.cos(rad) * FP * 1.5, u.y + Math.sin(rad) * FP * 1.5)) { want = a; break; }
  }
  const d = angDiff(u.heading, want);
  return {
    steer: Math.max(-FP, Math.min(FP, Math.round(d / spec.turnRate * FP))),
    throttle: (reverse ? -1 : 1) * (Math.abs(d) > 512 ? Math.round(FP * 0.25) : FP),
  };
}
globalThis.controller = {
  draft(h) {
    const d = h.draft; if (!d) return undefined;
    const pick = ["mbt", "mbt", "artillery", "scout"]; // 4+4+4+2=14 too much -> fallback below
    const alt = ["mbt", "mbt", "scout", "scout"];
    const cost = p => p.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    if (cost(pick) <= d.budget) return pick;
    return cost(alt) <= d.budget ? alt : undefined;
  },
  hello(h) {
    rules = h.rules; map = h.map; side = h.side;
    hill = [Math.floor(map.width / 2) * FP + FP / 2, Math.floor(map.height / 2) * FP + FP / 2];
  },
  tick(o) {
    tickN++;
    // focus target: weakest contact, tie-break nearest to squad centroid
    const alive = o.units.filter(u => u.alive);
    const cx = alive.reduce((s, u) => s + u.x, 0) / Math.max(1, alive.length);
    const cy = alive.reduce((s, u) => s + u.y, 0) / Math.max(1, alive.length);
    let focus = null, fs = Infinity;
    for (const c of o.contacts) {
      const s = (c.hpFrac / FP) * 40 + dist(cx, cy, c.x, c.y) / FP;
      if (s < fs) { fs = s; focus = c; }
    }
    const units = [];
    for (const u of o.units) {
      if (!u.alive) continue;
      const spec = rules.units[u.kind];
      const order = { id: u.id };
      const fd = focus ? dist(u.x, u.y, focus.x, focus.y) : Infinity;
      // objective goal
      let goal = hill, gs = -1;
      for (const ob of o.objectives || []) {
        if (ob.owner === side && ob.state === "held") continue;
        const s = ob.weight / (1 + dist(u.x, u.y, ob.x, ob.y) / FP);
        if (s > gs) { gs = s; goal = [ob.x, ob.y]; }
      }
      if (o.canMove) {
        if (u.blocked) { order.throttle = -FP; order.steer = FP; }
        else if (focus && u.kind === "artillery") {
          if (fd < spec.gun.minRange * 1.6) Object.assign(order, steerTo(u, spec, u.x * 2 - focus.x, u.y * 2 - focus.y));
          else if (fd > spec.gun.maxRange * 0.85) Object.assign(order, steerTo(u, spec, focus.x, focus.y));
        } else if (focus && u.kind === "scout") {
          // orbit at ~14 tiles: approach if far, strafe if close
          if (fd > 16 * FP) Object.assign(order, steerTo(u, spec, focus.x, focus.y));
          else if (fd < 9 * FP) Object.assign(order, steerTo(u, spec, u.x * 2 - focus.x, u.y * 2 - focus.y));
          else {
            const a = angleTo(u.x, u.y, focus.x, focus.y) + FULL / 4;
            Object.assign(order, steerTo(u, spec, u.x + Math.cos(a / FULL * 2 * Math.PI) * 8 * FP, u.y + Math.sin(a / FULL * 2 * Math.PI) * 8 * FP));
          }
        } else if (focus && fd <= spec.gun.maxRange * 0.9) {
          // in range: halt for zero dispersion, unless badly hurt and enemy very close
          if (u.hp < u.maxHp * 0.3 && fd < 6 * FP) Object.assign(order, steerTo(u, spec, u.x * 2 - focus.x, u.y * 2 - focus.y, true));
          else order.throttle = 0;
        } else if (focus && fd <= spec.gun.maxRange * 1.6) {
          Object.assign(order, steerTo(u, spec, focus.x, focus.y));
        } else {
          Object.assign(order, steerTo(u, spec, goal[0], goal[1]));
        }
      }
      if (focus) {
        if (spec.gun.mode === "direct") {
          order.aimAt = [focus.x, focus.y];
          const aimed = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, focus.x, focus.y))) <= spec.gun.aimTolerance;
          if (u.reload === 0 && aimed && fd <= spec.gun.maxRange) order.fire = true;
        } else if (spec.gun.mode === "indirect" && u.reload === 0 && fd >= spec.gun.minRange && fd <= spec.gun.maxRange) {
          // lead the target slightly by its heading/speed if available
          const lead = fd / FP * 0.12;
          const rad = (focus.heading || 0) / FULL * 2 * Math.PI;
          order.fire = [Math.round(focus.x + Math.cos(rad) * (focus.speed || 0) * lead * 20),
                        Math.round(focus.y + Math.sin(rad) * (focus.speed || 0) * lead * 20)];
        }
      }
      units.push(order);
    }
    return { units };
  },
};
