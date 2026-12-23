#!/usr/bin/env python3
"""由 OurAirports（公共領域）產生 assets/runways.json。

格式：{ICAO: "緯度,經度|06/24,60,x1,y1,x2,y2;…"}；60 為較小端的真方位，座標為等比例縮放到 0–100 的相對位置（y 向下）。
用法：python3 scripts/build_runways.py
"""
import csv, io, json, math, re, urllib.request
from pathlib import Path

URL = 'https://davidmegginson.github.io/ourairports-data/'
MIN_FT = 4500


def rows(name):
    with urllib.request.urlopen(URL + name, timeout=60) as r:
        return csv.DictReader(io.StringIO(r.read().decode('utf8')))


def num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def pack(runways):
    """回傳精簡字串；座標不全的跑道以方位畫在中心。"""
    out = []
    # 整座機場共用同一個投影原點與係數，平行跑道的相對位置才正確
    pts = [(num(r[f'{e}_latitude_deg']), num(r[f'{e}_longitude_deg'])) for r in runways for e in ('le', 'he')]
    pts = [p for p in pts if None not in p]
    lat0, lon0 = pts[0] if pts else (0, 0)
    k = math.cos(math.radians(lat0))
    for r in runways:
        # 美國用單位數（6L），統一補零
        le, he = (re.sub(r'^(\d)(?!\d)', r'0\1', r[k].strip().upper()) for k in ('le_ident', 'he_ident'))
        if not (re.fullmatch(r'\d{2}[LCR]?', le) and re.fullmatch(r'\d{2}[LCR]?', he)):
            if re.match(r'\d', le):
                print('略過', r['airport_ident'], le, he)
            continue
        c = [num(r[k]) for k in ('le_latitude_deg', 'le_longitude_deg', 'he_latitude_deg', 'he_longitude_deg')]
        ident_hdg = int(le[:2]) * 10
        hdg = num(r['le_heading_degT'])
        ends = None
        if None not in c:
            ends = [(c[1] - lon0) * k, lat0 - c[0], (c[3] - lon0) * k, lat0 - c[2]]
            calc = math.degrees(math.atan2(ends[2] - ends[0], ends[1] - ends[3])) % 360
            # 端點座標與跑道號差太多（資料兩端填反）就不採用
            if abs((calc - ident_hdg + 180) % 360 - 180) <= 45:
                hdg = calc
            else:
                ends = None
        if hdg is None or abs((hdg - ident_hdg + 180) % 360 - 180) > 45:
            hdg = ident_hdg
        out.append([f'{le}/{he}', round(hdg) % 360, ends])
    if not out:
        return ''
    out.sort(key=lambda o: o[0])
    # 有任何一條缺座標，相對位置就不可信：全部改以方位畫在中心
    if any(e is None for *_, e in out):
        for o in out:
            a = math.radians(o[1])
            o[2] = [-math.sin(a), math.cos(a), math.sin(a), -math.cos(a)]
    xs = [v for *_, e in out for v in e[::2]]
    ys = [v for *_, e in out for v in e[1::2]]
    size = max(max(xs) - min(xs), max(ys) - min(ys)) or 1
    cx, cy = (max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2
    at = lambda v, mid: round(50 + (v - mid) / size * 100)
    return ';'.join(f'{n},{h},{at(e[0], cx)},{at(e[1], cy)},{at(e[2], cx)},{at(e[3], cy)}' for n, h, e in out)


def main():
    airports = {r['ident']: (r['type'], f"{float(r['latitude_deg']):.2f},{float(r['longitude_deg']):.2f}") for r in rows('airports.csv')}
    by = {}
    for r in rows('runways.csv'):
        if r['closed'] != '1' and not re.search(r'WATER|GRS|GRASS|TURF', r['surface'].upper()):
            by.setdefault(r['airport_ident'], []).append(r)
    data = {}
    for icao, (kind, ll) in airports.items():
        rw = [r for r in by.get(icao, []) if (num(r['length_ft']) or 0) >= MIN_FT]
        longest = max((num(r['length_ft']) or 0 for r in rw), default=0)
        keep = kind == 'large_airport' or (kind == 'medium_airport' and longest >= (5000 if icao[0] in 'RVWZP' else 8000))
        if keep and re.fullmatch(r'[A-Z]{4}', icao):
            s = pack(rw)
            if s:
                data[icao] = f'{ll}|{s}'
    path = Path(__file__).resolve().parent.parent / 'assets' / 'runways.json'
    path.write_text(json.dumps(data, separators=(',', ':'), sort_keys=True))
    print(len(data), 'airports,', path.stat().st_size, 'bytes')


if __name__ == '__main__':
    main()
