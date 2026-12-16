#!/usr/bin/env python3
"""Copies the gate's word lists from src/gate.rs into mac/vit-drive.swift, so both versions ask about the
same things. Run after changing a list; tests/remote-drive.test.mjs fails if they differ."""
import re, pathlib
here = pathlib.Path(__file__).parent
rs = (here / 'src/gate.rs').read_text()
def arr(name):
    body = re.search(rf'pub const {name}: &\[&str\] = &\[(.*?)\n\];', rs, re.S).group(1)
    return re.findall(r'"((?:[^"\\]|\\.)*)"', body)
out = ['// RISKY-WORDS-START']
for rname, sname in [('RISKY_WORDS', 'riskyWords'), ('RISKY_PLAIN', 'riskyPlain'), ('BACKS_OUT', 'backsOutNames'), ('PASSWORD_WORDS', 'passwordWords')]:
    items = arr(rname)
    lines, cur = [], '   '
    for w in items:
        piece = f' "{w}",'
        if len(cur) + len(piece) > 118: lines.append(cur); cur = '   '
        cur += piece
    lines.append(cur)
    out.append(f'let {sname}: [String] = [\n' + '\n'.join(lines) + '\n]')
out.append('// RISKY-WORDS-END')
sw = here / 'mac/vit-drive.swift'
s = sw.read_text()
s = re.sub(r'// RISKY-WORDS-START.*?// RISKY-WORDS-END', lambda m: '\n'.join(out), s, flags=re.S)
sw.write_text(s)
print('lists copied:', {n: len(arr(n)) for n in ['RISKY_WORDS', 'RISKY_PLAIN', 'BACKS_OUT', 'PASSWORD_WORDS']})
