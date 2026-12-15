// v3.js - Visual polish v3 (2026-12-05): the plain decisions behind Disk health's headline card and drive tiles. Pure (UMD),
// tested in Hub/test/disks-v3.test.js. Scrutiny's device status bits: 1 = the drive's own SMART check failed, 2 = Scrutiny's rules flagged it.
//   headline(drives, now) -> { title, line, tone: bad|warn|good, healthy, total, pct }   drives: [{ status, temp, checked }]
//   pill(status, temp, rpm) -> { text, cls: warn|good }   heat(temp, rpm) -> '' | 'warm' | 'hot'  (rpm 0 = SSD)    look(protocol, rpm) -> [tile colour, emoji, kind]
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DisksV3 = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // Temperature limits (2026-12-06), the SAME numbers as the push (scripts\ops\drive-heat-watch.ps1) and the Tech row (health-collect.ps1):
  // hard drives warm at 50 C, hot at 53 C (the Toshiba MG06s are rated to 55 C); SSDs warm at 65 C, hot at 70 C.
  const LIMITS = { hdd: { warm: 50, hot: 53 }, ssd: { warm: 65, hot: 70 } };
  const HOT = LIMITS.hdd.hot, STALE_MS = 13 * 3600e3;
  function heat(temp, rpm) {   // -> '' | 'warm' | 'hot'; rpm undefined counts as a hard drive (the stricter limits)
    const l = rpm === 0 ? LIMITS.ssd : LIMITS.hdd;
    return temp >= l.hot ? 'hot' : temp >= l.warm ? 'warm' : '';
  }
  function headline(drives, now) {
    const ds = drives || [], total = ds.length;
    const bad = ds.filter((d) => d.status & 1).length;
    const warn = ds.filter((d) => !(d.status & 1) && d.status & 2).length;
    const hot = ds.filter((d) => !d.status && heat(d.temp, d.rpm) === 'hot').length;
    const warmN = ds.filter((d) => !d.status && heat(d.temp, d.rpm) === 'warm').length;
    const healthy = total - bad - warn;
    const latest = ds.map((d) => d.checked).filter(Boolean).sort().pop();
    const stale = !!latest && (now || Date.now()) - new Date(latest) > STALE_MS;
    const pct = total ? Math.round(healthy / total * 100) : 0;
    const s = (n, one, many) => (n === 1 ? one : many);
    if (!total) return { title: 'No drives yet', line: 'The first check runs 5 minutes after start-up.', tone: 'warn', healthy, total, pct };
    if (bad) return { title: `${bad} ${s(bad, 'drive is', 'drives are')} failing`, line: 'Copy anything important off it and replace it.', tone: 'bad', healthy, total, pct };
    if (warn) return { title: `${warn} ${s(warn, 'drive needs', 'drives need')} a look`, line: 'Early warning signs. Nothing to do yet but keep an eye on it.', tone: 'warn', healthy, total, pct };
    if (stale) return { title: 'No fresh readings', line: 'Over 13 hours since the last check: the task "Scrutiny collector" may have stopped.', tone: 'warn', healthy, total, pct };
    if (hot) return { title: `${hot} ${s(hot, 'drive runs', 'drives run')} hot`, line: `All ${total} pass their health checks. Check the rack's airflow.`, tone: 'warn', healthy, total, pct };
    if (warmN) return { title: `${warmN} ${s(warmN, 'drive is', 'drives are')} warm`, line: `All ${total} pass their health checks.`, tone: 'warn', healthy, total, pct };
    return { title: `All ${total} drives healthy`, line: '', tone: 'good', healthy, total, pct };
  }
  function pill(status, temp, rpm) {
    if (status & 1) return { text: 'Failing', cls: 'warn' };
    if (status & 2) return { text: 'Watch it', cls: 'warn' };
    const h = heat(temp, rpm);
    if (h === 'hot') return { text: `Hot ${temp}°`, cls: 'warn' };
    if (h === 'warm') return { text: `Warm ${temp}°`, cls: 'warn' };
    return { text: 'Healthy', cls: 'good' };
  }
  function look(protocol, rpm) {
    if (protocol === 'NVMe') return ['purple', '⚡', 'NVMe SSD'];
    if (rpm > 0) return ['sky', '💽', 'hard drive'];
    return ['mint', '💾', 'SSD'];
  }
  return { headline, pill, look, heat, HOT, LIMITS };
});
