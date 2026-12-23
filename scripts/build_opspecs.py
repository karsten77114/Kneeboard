#!/usr/bin/env python3
"""由公司手冊資料夾裡最新的 OpSpec R*.pdf 產生核准機場清單（Part C 6.4）。

輸出 worker/private/opspecs.json（公司資料，已被 .gitignore 排除，不可提交）；加 --upload 會接著上傳到後端 KV。
用法：python3 scripts/build_opspecs.py [--upload] [PDF 路徑]
任何一格無法確定就中止，不會產生不完整的清單。只能在 macOS 執行（使用系統內建文字辨識）。
"""
import difflib, json, re, subprocess, sys, tempfile, unicodedata
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MANUALS = Path.home() / 'Library/Mobile Documents/com~apple~CloudDocs/Flight/Starlux/Company Manual/OpSpec'
OUT = ROOT / 'worker/private/opspecs.json'
FLEETS = ['A21N', 'A339', 'A359', 'A35K']      # 依表格欄位順序，使用 ICAO 機型碼
HEADERS = ['A321-252NX', 'A330-941', 'A350-941', 'A350-1041']   # 必須與 FLEETS 同序；公司新增機型或換欄時要一起改
CYRILLIC = str.maketrans('АВЕКМНОРСТХІУ', 'ABEKMHOPCTXIY')
ALLOWED = re.compile(r'(?:[RAP]|RF)(?:, (?:RF|S))*')
# 跑道資料沒有收錄的機場
EXTRA_LL = {'VDTI': [11.36, 104.9213], 'RJNK': [36.3934, 136.4069]}


def letter(px):
    """24×12 字形 → A／R／P；認不出來回 None"""
    at = lambda x0, x1, y0, y1: sum(px[y * 24 + x] < 128 for y in range(y0, y1) for x in range(x0, x1)) / ((x1 - x0) * (y1 - y0))
    if at(1, 6, 0, 3) < 0.15 and at(8, 16, 0, 3) > 0.2 and at(0, 5, 9, 12) > 0.3 and at(17, 24, 9, 12) > 0.3:
        return 'A'
    if at(1, 6, 0, 3) > 0.45 and at(1, 6, 8, 12) > 0.45:
        low = at(14, 24, 8, 12)
        return 'R' if low > 0.3 else 'P' if low < 0.1 else None
    return None


def cell(text, shape):
    if text == '-':
        return ''
    if not shape:
        return None
    if shape['ar'] < 1.4:
        guess, read = letter(shape['px']), text.strip().upper().translate(CYRILLIC)
        return None if read in ('A', 'R', 'P') and read != guess else guess
    t = re.sub(r'\s*[,.]\s*', ', ', text.strip().upper().translate(CYRILLIC))
    # 第一個字母另以字形複核，避免 A, S 誤讀成 R, S
    return t if ALLOWED.fullmatch(t) and letter(shape.get('first') or [255] * 288) == t[0] else None


def icao(candidates, known):
    squeeze = lambda s: re.sub(r'I+', 'I', s)
    clean = [re.sub(r'[^A-Z]', '', unicodedata.normalize('NFKC', c).upper().translate(CYRILLIC)) for c in candidates]
    exact = {c for c in clean if c in known}
    if exact:                                    # 一列出現兩個代碼＝漏了格線
        return exact.pop() if len(exact) == 1 else None
    for c in clean:                              # 連續的 I 常被併成一個（WIII → WI）
        hits = [k for k in known if 'II' in k and squeeze(k) == squeeze(c)]
        if len(hits) == 1:
            return hits[0]
    return None


def convert(pages, known):
    """OCR 結果 → (清單, 問題)"""
    out, bad, dates = {}, [], set()
    # 完整性：頁次連續、第一頁是 6.4 開頭、最後一頁未滿、欄位標題正確、表格外沒有漏掉的列
    nums = [int(m[1]) if (m := re.search(r'C-6-(\d+)', ' '.join(p['footer']))) else None for p in pages]
    if None in nums or any(b != a + 1 for a, b in zip(nums, nums[1:])):
        bad.append(f'頁次讀不到或不連續：{nums}')
    if pages and 'AUTHORIZED AIRPORT LIST' not in pages[0]['head']:
        bad.append('第一頁不是 6.4 核准機場表的開頭，可能漏頁')
    if pages and pages[-1]['bottom'] > 0.8:
        bad.append('最後一頁表格已排滿，後面可能還有漏掉的頁，請目視確認')
    for pg in pages:
        heads = [re.sub(r'\s', '', c.upper().translate(CYRILLIC)) for c in pg['rows'][0]['cells'][1:]] if pg['rows'] else []
        # 容許單一字元誤讀（1041 → 104Ł），但必須最像同一欄的機型
        if [difflib.get_close_matches(h, HEADERS, 1, 0.85) for h in heads] != [[h] for h in HEADERS]:
            bad.append(f'第 {pg["page"]} 頁機型欄位與預期不同：{heads}')
        lost = [w for t in pg['footer'] for w in re.findall(r'\b[A-Z]{4}\b', t) if w in known]
        if lost:
            bad.append(f'第 {pg["page"]} 頁表格下方還有機場代碼：{lost}')
        m = re.search(r'([A-Z]{3})\s*(\d)\s*(\d)?\s*(20\d\d)', ' '.join(pg['footer']).upper())
        dates.add(f'{m[1]} {m[2]}{m[3] or ""} {m[4]}' if m else None)
        for n, r in enumerate(pg['rows'][1:], 1):
            code = icao([r['cells'][0], *r['code']], known)
            vals = [cell(t, s) for t, s in zip(r['cells'][1:], r['shapes'][1:])]
            if not code or None in vals or not any(vals) or code in out:
                bad.append(f'第 {pg["page"]} 頁第 {n} 列 {code or r["cells"][0]!r} {r["name"][:40]}：{r["cells"][1:]} → {vals}')
            else:
                out[code] = vals
    initials = [c[0] for c in out]               # 原表同字首內偶有對調，只查字首
    if initials != sorted(initials):
        bad.append('機場代碼沒有依字母排序，可能有誤讀')
    if not pages or len(dates) != 1 or None in dates:
        bad.append(f'生效日期不一致或讀不到：{dates}')
    return out, bad, next(iter(dates), None)


def main():
    args = [a for a in sys.argv[1:] if a != '--upload']
    pdf = Path(args[0]) if args else max(MANUALS.glob('OpSpec R*.pdf'), key=lambda p: int(re.search(r'R(\d+)', p.stem)[1]))
    rev = int(re.search(r'R(\d+)', pdf.stem)[1])
    runways = json.loads((ROOT / 'assets/runways.json').read_text())
    known = set(runways) | set(EXTRA_LL)
    with tempfile.TemporaryDirectory() as tmp:
        exe = f'{tmp}/ocr'
        subprocess.run(['swiftc', '-O', str(ROOT / 'scripts/opspecs_ocr.swift'), '-o', exe], check=True, stderr=subprocess.DEVNULL)
        res = subprocess.run([exe, str(pdf)], check=True, capture_output=True, text=True)
    pages = [json.loads(l) for l in res.stdout.splitlines() if l.startswith('{')]
    airports, bad, eff = convert(pages, known)
    if bad:
        sys.exit('有儲存格無法確定，未產生清單：\n' + '\n'.join(bad))
    effective = datetime.strptime(eff, '%b %d %Y').strftime('%Y-%m-%d')
    ll = lambda c: [float(x) for x in runways[c].split('|')[0].split(',')] if c in runways else EXTRA_LL[c]
    data = {'rev': rev, 'effective': effective, 'fleets': FLEETS, 'airports': {c: [*ll(c), *v] for c, v in sorted(airports.items())}}
    old = json.loads(OUT.read_text()) if OUT.exists() else None
    print(f'{pdf.name}：{len(airports)} 個機場，生效 {effective}')
    print('各機型：', {f: sum(bool(v[i]) for v in airports.values()) for i, f in enumerate(FLEETS)})
    if old:
        a, b = old['airports'], data['airports']
        print(f'與前一份 R{old["rev"]} 比較：')
        for c in sorted(set(a) | set(b)):
            if a.get(c, [])[2:] != b.get(c, [])[2:]:
                print(f'  {c}：{a[c][2:] if c in a else "（無）"} → {b[c][2:] if c in b else "（移除）"}')
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')))
    print('已寫入', OUT.relative_to(ROOT))
    if '--upload' in sys.argv:
        subprocess.run(['npx', 'wrangler', 'kv', 'key', 'put', 'opspecs', '--binding', 'NOTICES_KV', '--remote', '--path', str(OUT)], cwd=ROOT / 'worker', check=True)


if __name__ == '__main__':
    main()
