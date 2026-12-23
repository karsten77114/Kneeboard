import unittest
import build_opspecs as b

A = {'ar': .9, 'px': [0 if (abs(x - 11.5) <= 1 + y) and not (y > 8 and 6 < x < 16) else 255 for y in range(12) for x in range(24)]}
R = [0 if x < 6 or (y < 2 and x < 16) or (y > 7 and 2 * y - 2 <= x < 2 * y + 4) else 255 for y in range(12) for x in range(24)]
WIDE = {'ar': 2.1, 'px': [255] * 288, 'first': R}
HEAD = {'code': [], 'cells': ['ICAO CODE', *b.HEADERS], 'shapes': [], 'name': ''}


def page(*rows, footer='Effective Date : DEC 1 8 2026', no=3):
    return {'page': 1, 'head': '6.4 AUTHORIZED AIRPORT LIST', 'bottom': .5, 'footer': [footer, f'Page : C-6-{no}'], 'rows': [HEAD, *rows]}


def row(code, *cells):
    return {'code': [], 'name': '', 'cells': [code, *(c[0] for c in cells)], 'shapes': [[], *(c[1] for c in cells)]}


DASH = ('-', [])


class Convert(unittest.TestCase):
    def test_reads_letters_codes_and_date(self):
        out, bad, date = b.convert([page(row('КРНХ', DASH, ('', A), ('R,S', WIDE), DASH), row('WI', ('', A), DASH, DASH, DASH))], {'KPHX', 'WIII'})
        self.assertEqual((bad, date), ([], 'DEC 18 2026'))
        self.assertEqual(out, {'KPHX': ['', 'A', 'R, S', ''], 'WIII': ['A', '', '', '']})

    def test_uncertain_cells_are_reported_not_guessed(self):
        blank = {'ar': .9, 'px': [255] * 288}
        for bad_cell in (('', []), ('', blank), ('R', A), ('X, S', WIDE), ('A, S', WIDE)):
            _, bad, _ = b.convert([page(row('KPHX', bad_cell, DASH, DASH, DASH))], {'KPHX'})
            self.assertEqual(len(bad), 1, bad_cell)
        for rows in ([row('KPHX', DASH, DASH, DASH, DASH)], [row('ZZZZ', ('', A), DASH, DASH, DASH)], [row('KPHX', ('', A), DASH, DASH, DASH)] * 2):
            self.assertEqual(len(b.convert([page(*rows)], {'KPHX'})[1]), 1)

    def test_missing_pages_rows_or_moved_columns_are_reported(self):
        known = {'KPHX', 'KSEA'}
        r1, r2 = row('KPHX', ('', A), DASH, DASH, DASH), row('KSEA', ('', A), DASH, DASH, DASH)
        ok = page(r1)
        self.assertEqual(b.convert([ok, page(r2, no=4)], known)[1], [])
        self.assertTrue(b.convert([ok, page(r2, no=5)], known)[1])
        moved = {**HEAD, 'cells': ['ICAO CODE', *reversed(b.HEADERS)]}
        for p in ({**ok, 'head': ''}, {**ok, 'bottom': .9}, {**ok, 'rows': [moved, r1]}, {**ok, 'footer': ok['footer'][:1]},
                  {**ok, 'footer': [*ok['footer'], 'KSEA']}, {**ok, 'rows': [HEAD, {**r1, 'code': ['KSEA']}]}, page(row('RCTP', ('', A), DASH, DASH, DASH), r1)):
            self.assertTrue(b.convert([p], known | {'RCTP'})[1], p)
        misread = {**HEAD, 'cells': ['ICAO CODE', *b.HEADERS[:3], 'A350-104Ł']}
        self.assertEqual(b.convert([{**ok, 'rows': [misread, r1]}], known)[1], [])

    def test_dates_must_agree(self):
        r = row('KPHX', ('', A), DASH, DASH, DASH)
        self.assertTrue(b.convert([page(r, footer='')], {'KPHX'})[1])
        self.assertTrue(b.convert([], {'KPHX'})[1])


if __name__ == '__main__':
    unittest.main()
