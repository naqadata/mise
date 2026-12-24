"""Synthetic local SQLite research reference. Not a D1 or production test."""
import concurrent.futures
import sqlite3
import tempfile
import time
from pathlib import Path


def connect(path):
    con = sqlite3.connect(path, timeout=10, isolation_level=None)
    con.execute('PRAGMA busy_timeout=10000')
    return con


def run(path):
    with connect(path) as con:
        con.executescript('''
            CREATE TABLE requests (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL,
              deadline INTEGER NOT NULL, result TEXT);
            CREATE TABLE recipes (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, value TEXT);
            CREATE TABLE ledger (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL,
              outcome TEXT NOT NULL);
            INSERT INTO recipes VALUES ('synthetic', 1, 'before');
        ''')

    def admit(i):
        with connect(path) as con:
            row = con.execute('''INSERT INTO requests(id,fingerprint,deadline)
                SELECT ?,?,? WHERE (SELECT count(*) FROM requests) < 5
                ON CONFLICT(id) DO NOTHING RETURNING id''',
                (str(i), 'synthetic', 100)).fetchone()
            return row is not None

    start = time.monotonic()
    with concurrent.futures.ThreadPoolExecutor(max_workers=20) as pool:
        admitted = sum(pool.map(admit, range(20)))
    elapsed = (time.monotonic() - start) * 1000
    assert admitted == 5

    # Request 0 need not win admission; select an admitted id for the race.
    with connect(path) as con:
        identity = con.execute('SELECT id FROM requests LIMIT 1').fetchone()[0]
        con.execute("UPDATE requests SET id='target' WHERE id=?", (identity,))
    def race(value):
        with connect(path) as con:
            return con.execute('''UPDATE requests SET result=?
                WHERE id='target' AND deadline > 50 AND result IS NULL RETURNING result''',
                (value,)).fetchone()
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        winners = [r for r in pool.map(race, map(str, range(10))) if r]
    assert len(winners) == 1
    with connect(path) as con:
        assert con.execute("UPDATE requests SET result='late' WHERE id='target' AND deadline > 100 RETURNING id").fetchone() is None

    def apply(identity, fingerprint, expected, value):
        con = connect(path)
        try:
            con.execute('BEGIN IMMEDIATE')
            prior = con.execute('SELECT fingerprint,outcome FROM ledger WHERE id=?', (identity,)).fetchone()
            if prior:
                con.execute('COMMIT')
                return prior[1] if prior[0] == fingerprint else 'conflict'
            changed = con.execute('''UPDATE recipes SET value=?,revision=revision+1
                WHERE id='synthetic' AND revision=? RETURNING revision''', (value, expected)).fetchone()
            outcome = 'updated' if changed else 'stale'
            con.execute('INSERT INTO ledger VALUES (?,?,?)', (identity, fingerprint, outcome))
            con.execute('COMMIT')
            return outcome
        finally:
            con.close()
    # Treat the first result as lost after commit; a retry consults the durable ledger.
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        retries = list(pool.map(lambda _: apply('operation', 'v1', 1, 'after'), range(10)))
    assert retries == ['updated'] * 10
    assert apply('operation', 'v1', 1, 'after') == 'updated'
    assert apply('operation', 'changed', 1, 'other') == 'conflict'
    assert apply('second', 'v2', 1, 'other') == 'stale'
    with connect(path) as con:
        assert con.execute('SELECT revision,value FROM recipes').fetchone() == (2, 'after')
    print(f'20 concurrent admissions: {admitted}/5 admitted in {elapsed:.1f} ms; '
          '10 completions: 1 winner; late completion rejected; '
          'lost response retry, conflict and stale revision preserved one update')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='mise43-research-') as directory:
        run(Path(directory) / 'synthetic.sqlite3')
