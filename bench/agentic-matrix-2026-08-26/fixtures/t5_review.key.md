PLANTED DEFECTS (ground truth)
D1 line 38  `for (let i = 0; i <= s.events.length; i++)` off-by-one -> ev undefined -> TypeError reading .at
D2 line 46  prune cutoff math: maxAgeDays * 24 * 60 * 1000 is minutes not days (missing * 60) -> deletes almost everything
D3 line 12  catch swallows every error incl. corrupt JSON -> silently returns {} and the next save() overwrites real data (data loss)
D4 line 18  save() is not atomic and has no mkdir; first run throws ENOENT, a crash mid-write truncates the store
D5 line 43  pctOfLimit divides by limit with no guard: limit 0 -> Infinity, and no rounding guard on NaN
DECOYS (should NOT be reported as defects)
X1 WINDOW_MS constant is fine
X2 module.exports exposing load/save is a design choice, not a defect
