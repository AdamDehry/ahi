// Preload for subprocess tests: freezes the clock at AHI_FAKE_NOW (then lets it
// tick forward in real time), so a hook run can be placed at 5:58 PM Eastern,
// across midnight, or inside a DST transition. Used identically by the
// paired-arm run against the pre-change source, so both arms see the same moment.
const fixed = process.env.AHI_FAKE_NOW;
if (fixed) {
  const base = Date.parse(fixed);
  if (!Number.isFinite(base)) throw new Error(`AHI_FAKE_NOW is not an instant: ${fixed}`);
  const RealDate = Date;
  const t0 = performance.now();
  const current = () => base + Math.floor(performance.now() - t0);
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(current());
      else super(...args);
    }
    static now() {
      return current();
    }
  }
  globalThis.Date = FakeDate;
}
