import { describe, it, expect } from 'vitest'
import {
  sqlStr,
  quoteIdent,
  autoQuoteFormula,
  isSafeQuotedFormula,
  finiteNum,
  safeWin,
  safeScope,
  safeRollup,
  rollupExpr,
  safeExportLevel,
  safeAgg,
  aggExpr,
  safeNameList,
  csvEsc,
  safeCsvName,
} from './security'

/**
 * Tests for the main process's sanitising boundary.
 *
 * These are written as a record of the threat model, not just of the code: each
 * block names the attack it prevents. The premise throughout is the one stated in
 * SECURITY.md — every byte inside a Cell List, Formula KPI, or counter CSV is
 * untrusted, because those files routinely arrive from colleagues or downloads.
 */

/* ------------------------------------------------------------------ */
/* quoteIdent — CSV header → SQL identifier (§31)                      */
/* ------------------------------------------------------------------ */

describe('quoteIdent', () => {
  it('wraps a plain name', () => {
    expect(quoteIdent('avail_time')).toBe('"avail_time"')
  })

  it('preserves the special characters real counter names contain', () => {
    // Spaces, dots, parenthesised units and hyphens are all legitimate.
    expect(quoteIdent('L.Traffic.DL.PktDelay.Time.QCI.1 (ms)')).toBe('"L.Traffic.DL.PktDelay.Time.QCI.1 (ms)"')
    expect(quoteIdent('L.E-RAB.AbnormRel')).toBe('"L.E-RAB.AbnormRel"')
  })

  it('doubles embedded quotes so a header cannot escape the identifier', () => {
    // The attack: a counter column literally named
    //   x" DOUBLE); COPY (SELECT …) TO 'C:/…/Startup/pwn.bat'; --
    // Interpolated without escaping, this closes CREATE TABLE's paren, ends the
    // statement, and runs an arbitrary COPY in the main process.
    const malicious = `x" DOUBLE); COPY (SELECT 1) TO 'pwn.bat'; --`
    const quoted = quoteIdent(malicious)

    // Every inner quote is doubled, so the whole payload stays ONE identifier.
    expect(quoted).toBe(`"x"" DOUBLE); COPY (SELECT 1) TO 'pwn.bat'; --"`)
    // Sanity: the only undoubled quotes are the outer delimiters.
    expect(quoted.slice(1, -1).split('"').length - 1).toBe(2)
  })

  it('handles a name that is nothing but quotes', () => {
    expect(quoteIdent('"')).toBe('""""')
  })
})

/* ------------------------------------------------------------------ */
/* sqlStr — string literals                                            */
/* ------------------------------------------------------------------ */

describe('sqlStr', () => {
  it('quotes and doubles single quotes', () => {
    expect(sqlStr('cluster A')).toBe("'cluster A'")
    expect(sqlStr("O'Brien")).toBe("'O''Brien'")
  })

  it('neutralises a cluster name that tries to close the literal', () => {
    // Cluster names come from the Cell List CSV and are interpolated into WHERE.
    expect(sqlStr("x' OR 1=1 --")).toBe("'x'' OR 1=1 --'")
  })
})

/* ------------------------------------------------------------------ */
/* autoQuoteFormula — AlaSQL → DuckDB (§8)                             */
/* ------------------------------------------------------------------ */

describe('autoQuoteFormula', () => {
  it('converts AlaSQL brackets to DuckDB quotes', () => {
    expect(autoQuoteFormula('SUM([avail_time])', [])).toBe('SUM("avail_time")')
  })

  it('quotes known counter columns, longest match first', () => {
    const cols = ['dl_prb', 'dl_prb_used']
    // Without longest-first ordering, "dl_prb" would corrupt "dl_prb_used".
    expect(autoQuoteFormula('SUM(dl_prb_used)/SUM(dl_prb)', cols)).toBe('SUM("dl_prb_used")/SUM("dl_prb")')
  })

  it('quotes dotted identifiers that are not in the known column list', () => {
    // Fallback tokenizer: without it DuckDB throws a parser error on the dots.
    const out = autoQuoteFormula('SUM(L.E-RAB.AbnormRel) / SUM(L.E-RAB.NormRel)', [])
    expect(out).toBe('SUM("L.E-RAB.AbnormRel") / SUM("L.E-RAB.NormRel")')
  })

  it('keeps a trailing unit suffix inside the quotes', () => {
    const out = autoQuoteFormula('SUM(L.Traffic.DL.PktDelay.Time.QCI.1 (ms))', [])
    expect(out).toBe('SUM("L.Traffic.DL.PktDelay.Time.QCI.1 (ms)")')
  })

  it('leaves already-quoted spans alone and does not touch function names', () => {
    const out = autoQuoteFormula('sum("a.b") / nullif(sum("c.d"), 0)', [])
    expect(out).toBe('sum("a.b") / nullif(sum("c.d"), 0)')
  })
})

/* ------------------------------------------------------------------ */
/* isSafeQuotedFormula — the allowlist (§29)                           */
/* ------------------------------------------------------------------ */

describe('isSafeQuotedFormula — legitimate formulas', () => {
  it.each([
    'SUM("avail_time") / NULLIF(SUM("total_time"), 0) * 100',
    '(SUM("a") - SUM("b")) / 100.5',
    'AVG("x")',
    'ROUND(COALESCE(MAX("a"), 0), 2)',
    'GREATEST(MIN("a"), LEAST(COUNT("b"), 10))',
    'sum("a") + AvG("b")', // case-insensitive
  ])('accepts %s', (f) => {
    expect(isSafeQuotedFormula(f)).toBe(true)
  })
})

describe('isSafeQuotedFormula — rejects injection', () => {
  it('rejects a statement separator', () => {
    expect(isSafeQuotedFormula('SUM("a") ; DROP TABLE cell_counters')).toBe(false)
  })

  it('rejects DuckDB file/network functions — the exfiltration vector', () => {
    // These are exactly what §29 exists to stop: reading local files or reaching
    // the network from inside a formula.
    expect(isSafeQuotedFormula(`read_text('C:/Users/x/.ssh/id_rsa')`)).toBe(false)
    expect(isSafeQuotedFormula(`SUM("a") + read_csv('https://evil.test/x')`)).toBe(false)
    expect(isSafeQuotedFormula(`read_blob('x')`)).toBe(false)
  })

  it('rejects subqueries and any unknown identifier', () => {
    expect(isSafeQuotedFormula('(SELECT 1)')).toBe(false)
    expect(isSafeQuotedFormula('SUM("a") + version()')).toBe(false)
  })

  it('rejects unbalanced parentheses instead of letting a parser error escape', () => {
    // A formula truncated by a spreadsheet editor must degrade to an empty KPI,
    // not break the whole query (§ v1.8.1).
    expect(isSafeQuotedFormula('SUM("a"')).toBe(false)
    expect(isSafeQuotedFormula('SUM("a"))')).toBe(false)
  })
})

describe('isSafeQuotedFormula — bypass attempts', () => {
  it('rejects SQL comments, which would truncate the generated statement', () => {
    // `-`, `/` and `*` are all legal arithmetic, so comments would otherwise slip
    // past the character check and comment out the rest of the SELECT.
    expect(isSafeQuotedFormula('1 --')).toBe(false)
    expect(isSafeQuotedFormula('SUM("a") -- ')).toBe(false)
    expect(isSafeQuotedFormula('SUM("a") /* x */')).toBe(false)
    expect(isSafeQuotedFormula('1 /*')).toBe(false)
  })

  it('rejects dollar-quoted strings', () => {
    expect(isSafeQuotedFormula('$$anything$$')).toBe(false)
    expect(isSafeQuotedFormula('$tag$x$tag$')).toBe(false)
  })

  it("rejects escape-string literals (e'…')", () => {
    expect(isSafeQuotedFormula(`e'\\x41'`)).toBe(false)
  })

  it('rejects any bare single quote — no string literal can reach DuckDB', () => {
    // Single quotes are the delivery mechanism for every file/network function
    // argument, so none may survive outside a quoted identifier.
    expect(isSafeQuotedFormula(`SUM('a')`)).toBe(false)
  })

  it('rejects a payload hidden after an unbalanced quote', () => {
    // Quote-boundary desync: the validator and DuckDB must not disagree about
    // where an identifier ends in a way that leaves executable SQL bare.
    expect(isSafeQuotedFormula(`SUM("a) + read_text('x'`)).toBe(false)
  })

  it('blocks a malicious formula end-to-end, through autoQuoteFormula first', () => {
    // The real pipeline: the Formula CSV value is auto-quoted, and only then
    // validated. Quoting must not accidentally launder a payload into safety.
    const attack = `SUM([avail_time]) / 0 + read_text('C:/secret.txt')`
    const quoted = autoQuoteFormula(attack, ['avail_time'])
    expect(isSafeQuotedFormula(quoted)).toBe(false)
  })
})

/* ------------------------------------------------------------------ */
/* IPC input validation (§29)                                          */
/* ------------------------------------------------------------------ */

describe('finiteNum / safeWin / safeScope', () => {
  it('accepts real numbers and numeric strings', () => {
    expect(finiteNum(1747440000000, 'ts')).toBe(1747440000000)
    expect(finiteNum('42', 'ts')).toBe(42)
  })

  it('throws on anything that is not finite — it would land in raw SQL', () => {
    // Types are not enforced across the IPC bridge, so these are all reachable.
    // The property that matters: no non-numeric text ever reaches the SQL string.
    for (const bad of [NaN, Infinity, -Infinity, 'abc', undefined, {}, '1; DROP TABLE t', '2024-01-01']) {
      expect(() => finiteNum(bad, 'ts')).toThrow(/Invalid numeric value for ts/)
    }
  })

  it('coerces null / empty-ish values to 0 rather than throwing (documented wart)', () => {
    // `Number(null)`, `Number('')` and `Number([])` are all 0 in JavaScript, so
    // these slip through as a finite number. That is harmless — 0 is a valid
    // timestamp bound and cannot alter the SQL's shape — but it is surprising
    // enough to pin down, so a future change to this function is a deliberate one.
    expect(finiteNum(null, 'ts')).toBe(0)
    expect(finiteNum('', 'ts')).toBe(0)
    expect(finiteNum([], 'ts')).toBe(0)
  })

  it('validates both ends of a window', () => {
    expect(safeWin({ startTs: 1, endTs: 2 }, 'before')).toEqual({ startTs: 1, endTs: 2 })
    expect(() => safeWin(undefined, 'before')).toThrow(/before\.startTs/)
    expect(() => safeWin({ startTs: 1, endTs: NaN }, 'after')).toThrow(/after\.endTs/)
  })

  it('constrains scope to the known enum, defaulting to "all"', () => {
    expect(safeScope('cluster')).toBe('cluster')
    expect(safeScope('cell')).toBe('cell')
    // Anything unrecognised — including an injection attempt — collapses to 'all'
    // rather than reaching the GROUP BY clause.
    expect(safeScope('entity_cell; DROP TABLE t')).toBe('all')
    expect(safeScope(null)).toBe('all')
    expect(safeScope('__proto__')).toBe('all')
  })
})

/* ------------------------------------------------------------------ */
/* csvEsc — spreadsheet formula injection (§31)                        */
/* ------------------------------------------------------------------ */

describe('csvEsc', () => {
  it('quotes fields containing a delimiter, quote or newline', () => {
    expect(csvEsc('a,b')).toBe('"a,b"')
    expect(csvEsc('say "hi"')).toBe('"say ""hi"""')
    expect(csvEsc('line1\nline2')).toBe('"line1\nline2"')
  })

  it('defuses cells Excel would execute', () => {
    // Cell/eNodeB/cluster names come from the untrusted CSV.
    expect(csvEsc('=1+1')).toBe("'=1+1")
    // The classic DDE payload. No comma/quote/newline, so it needs no CSV
    // quoting — only the leading apostrophe that stops Excel evaluating it.
    expect(csvEsc(`=cmd|' /c calc'!A0`)).toBe(`'=cmd|' /c calc'!A0`)
    expect(csvEsc('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(csvEsc('+cmd|calc')).toBe("'+cmd|calc")
    // A leading tab also triggers evaluation. It needs the apostrophe but no CSV
    // quoting — tab is not the delimiter, so the field stays bare.
    expect(csvEsc('\t=1+1')).toBe(`'\t=1+1`)
    // A leading CR does force quoting, since it would otherwise break the row.
    expect(csvEsc('\r=1+1')).toBe(`"'\r=1+1"`)
  })

  it('leaves genuine numbers intact', () => {
    // A counter of -5 must stay numeric, not become the text '-5. The exemption
    // is safe precisely because it is keyed on parsing as a finite number: a
    // value that parses as a number cannot also carry a formula payload.
    expect(csvEsc(-5)).toBe('-5')
    expect(csvEsc('-5')).toBe('-5')
    expect(csvEsc('-0.25')).toBe('-0.25')
    expect(csvEsc('+1')).toBe('+1')
    expect(csvEsc('-1e3')).toBe('-1e3')
  })

  it('renders null and undefined as empty', () => {
    expect(csvEsc(null)).toBe('')
    expect(csvEsc(undefined)).toBe('')
  })
})

/* ------------------------------------------------------------------ */
/* safeCsvName — dialog + temp file naming (§33)                       */
/* ------------------------------------------------------------------ */

describe('safeCsvName', () => {
  it('keeps a well-formed name', () => {
    expect(safeCsvName('raw_data_cell_2026-01-01.csv', 'x.csv')).toBe('raw_data_cell_2026-01-01.csv')
  })

  it('forces a .csv extension', () => {
    // writeTempFile must not become a way to drop a .bat or .dll into %TEMP%.
    expect(safeCsvName('payload.bat', 'x.csv')).toBe('payload.bat.csv')
    expect(safeCsvName('report', 'x.csv')).toBe('report.csv')
    expect(safeCsvName('UPPER.CSV', 'x.csv')).toBe('UPPER.CSV')
  })

  it('strips directories so the renderer cannot choose a location', () => {
    // Forward slashes are separators on every platform.
    expect(safeCsvName('C:/Users/adhy/.ssh/id_rsa', 'x.csv')).toBe('id_rsa.csv')
    expect(safeCsvName('../../../evil.csv', 'x.csv')).toBe('evil.csv')
  })

  it('never lets a path separator survive, whatever the spelling', () => {
    // The guarantee is platform-independent even though the exact output is not:
    // `path.basename` treats `\` as a separator only on Windows, so elsewhere the
    // backslashes fall to the illegal-character replacement instead. Either way
    // the result is a single bare file name — no traversal, no directory.
    for (const attempt of [
      '..\\..\\Startup\\run.csv',
      'C:\\Windows\\System32\\evil.csv',
      '../../etc/passwd',
      'sub/dir/report.csv',
    ]) {
      const out = safeCsvName(attempt, 'x.csv')
      expect(out).not.toMatch(/[/\\]/)
      expect(out.toLowerCase().endsWith('.csv')).toBe(true)
    }
  })

  it('replaces characters Windows forbids in a file name', () => {
    expect(safeCsvName('a<b>c:d|e?f*g.csv', 'x.csv')).toBe('a_b_c_d_e_f_g.csv')
  })

  it('falls back when nothing usable is left', () => {
    expect(safeCsvName('', 'fallback.csv')).toBe('fallback.csv')
    expect(safeCsvName('...', 'fallback.csv')).toBe('fallback.csv')
    expect(safeCsvName(null, 'fallback.csv')).toBe('fallback.csv')
    expect(safeCsvName(undefined, 'fallback.csv')).toBe('fallback.csv')
  })
})


/* ------------------------------------------------------------------ */
/* safeRollup / rollupExpr — cluster roll-up enum → SQL (§41)          */
/* ------------------------------------------------------------------ */

describe('safeRollup', () => {
  it('accepts the four known roll-ups', () => {
    expect(safeRollup('weighted')).toBe('weighted')
    expect(safeRollup('median')).toBe('median')
    expect(safeRollup('p10')).toBe('p10')
    expect(safeRollup('p90')).toBe('p90')
  })

  it('falls back to the weighted total for anything else', () => {
    // Falling back to `weighted` — the pre-§41 behaviour — is the safe default:
    // an unrecognised value can only make the app behave as it always did.
    for (const bad of ['p50', 'MEDIAN', '', null, undefined, 0, {}, []]) {
      expect(safeRollup(bad)).toBe('weighted')
    }
  })

  it('does not let an IPC string choose the aggregate function', () => {
    // The attack this closes: if the roll-up name reached SQL as text, a payload
    // like this would be a second injection sink alongside the formula column.
    // It is a lookup key, never a fragment — an unknown key is simply not one.
    expect(safeRollup("median(x) FROM t; COPY (SELECT 1) TO 'pwn.csv'; --")).toBe('weighted')
  })
})

describe('rollupExpr', () => {
  it('emits the fixed statistic for each roll-up', () => {
    expect(rollupExpr('median', 'k0')).toBe('median(k0)')
    expect(rollupExpr('p10', 'k1')).toBe('quantile_cont(k1, 0.1)')
    expect(rollupExpr('p90', 'k2')).toBe('quantile_cont(k2, 0.9)')
  })

  it('refuses to build an outer aggregate for the weighted roll-up', () => {
    // "weighted" means there is no second level at all; silently emitting one
    // would wrap an already-pooled value in a median over a single row.
    expect(() => rollupExpr('weighted', 'k0')).toThrow()
  })

  it('does NOT widen the formula allowlist', () => {
    // median/quantile_cont are generated here, on internal `kN` aliases only.
    // A user formula naming them must still be rejected (§29), or the roll-up
    // would have quietly opened a door the allowlist exists to keep shut.
    expect(isSafeQuotedFormula('median("a")')).toBe(false)
    expect(isSafeQuotedFormula('quantile_cont("a", 0.5)')).toBe(false)
  })
})


/* ------------------------------------------------------------------ */
/* safeExportLevel / safeAgg / aggExpr — cluster raw export (§43)      */
/* ------------------------------------------------------------------ */

describe('safeExportLevel', () => {
  it('accepts the two known levels', () => {
    expect(safeExportLevel('entity')).toBe('entity')
    expect(safeExportLevel('cluster')).toBe('cluster')
  })

  it('falls back to the per-entity export for anything else', () => {
    // `entity` is the pre-§43 shape, so an unrecognised value can only make the
    // export behave the way it always did.
    for (const bad of ['Cluster', 'cell', '', null, undefined, 0, {}, []]) {
      expect(safeExportLevel(bad)).toBe('entity')
    }
  })
})

describe('safeAgg', () => {
  it('accepts the four operators the KPI panel offers', () => {
    expect(safeAgg('SUM')).toBe('SUM')
    expect(safeAgg('AVG')).toBe('AVG')
    expect(safeAgg('MAX')).toBe('MAX')
    expect(safeAgg('MIN')).toBe('MIN')
  })

  it('falls back to SUM for anything else, case included', () => {
    // Case-sensitive on purpose: the value is a lookup key, not something to be
    // normalised into SQL. `sum` is simply not one of the four.
    for (const bad of ['sum', 'COUNT', 'median', '', null, undefined, 0, {}, []]) {
      expect(safeAgg(bad)).toBe('SUM')
    }
  })

  it('does not let an IPC string choose the aggregate function', () => {
    // The attack this closes: the operator arrives per counter from the renderer,
    // so if it reached SQL as text it would be an injection sink one level below
    // the formula column. It is a lookup key — an unknown key is simply not one.
    expect(safeAgg("SUM(x) FROM t; COPY (SELECT 1) TO 'pwn.csv'; --")).toBe('SUM')
    expect(safeAgg('read_text')).toBe('SUM')
  })
})

describe('aggExpr', () => {
  it('wraps an already-quoted identifier in the chosen operator', () => {
    expect(aggExpr('AVG', quoteIdent('L.Traffic.DL (GB)'))).toBe('AVG("L.Traffic.DL (GB)")')
    expect(aggExpr('SUM', '"avail_time"')).toBe('SUM("avail_time")')
  })

  it('re-validates its operator rather than trusting the caller', () => {
    // Defence in depth: a future caller that forgets safeAgg still cannot emit
    // an arbitrary function name here.
    expect(aggExpr('COUNT' as never, '"x"')).toBe('SUM("x")')
  })

  it('does NOT widen the formula allowlist', () => {
    // The operators are generated here from a validated enum. A user formula is
    // still judged only by isSafeQuotedFormula (§29) — COUNT stays out of reach
    // of this path, and the four that are allowed there remain allowed there.
    expect(isSafeQuotedFormula('AVG("a")')).toBe(true)
    expect(isSafeQuotedFormula('median("a")')).toBe(false)
  })
})

/* ------------------------------------------------------------------ */
/* safeNameList — raw export cluster filter (§45)                      */
/* ------------------------------------------------------------------ */

describe('safeNameList', () => {
  it('treats an absent filter as "no filter"', () => {
    expect(safeNameList(undefined)).toBeNull()
    expect(safeNameList(null)).toBeNull()
  })

  it('keeps the string entries, deduplicated, in order', () => {
    expect(safeNameList(['CL_X', 'CORE', 'CL_X'])).toEqual(['CL_X', 'CORE'])
    expect(safeNameList([])).toEqual([])
  })

  it('fails closed on anything that is not an array', () => {
    // A filter that arrives mangled must not quietly become "export everything":
    // an empty list is what the export turns into `1 = 0`.
    for (const bad of ['CL_X', 0, 1, true, {}, { 0: 'CL_X', length: 1 }]) {
      expect(safeNameList(bad)).toEqual([])
    }
  })

  it('drops non-string entries rather than stringifying them', () => {
    // `String({toString(){…}})` would run renderer-shaped code in the main process
    // and `String(null)` would invent a cluster literally named "null".
    expect(safeNameList(['CL_X', 42, null, { toString: () => "x' OR 1=1 --" }, ['CORE']])).toEqual(['CL_X'])
  })

  it('leaves quoting to sqlStr — a hostile name survives as one literal', () => {
    const [name] = safeNameList(["x') OR 1=1 --"])!
    expect(sqlStr(name)).toBe("'x'') OR 1=1 --'")
  })
})
