"""Shared key helpers: parse key names, score a guess against rekordbox."""
import re

NOTES = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}
NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']


def camelot_minor(n):
    # 8A = A minor; each step +1 is a fifth up (+7 semitones)
    return (9 + 7 * (n - 8)) % 12


def parse(s):
    """-> (pc, 'maj'|'min') or None"""
    if not s:
        return None
    s = s.strip()
    m = re.fullmatch(r'(\d{1,2})\s*([ABab])', s)
    if m:  # Camelot
        n, l = int(m[1]), m[2].upper()
        pc = camelot_minor(n)
        return (pc, 'min') if l == 'A' else ((pc + 3) % 12, 'maj')
    m = re.fullmatch(r'(\d{1,2})\s*([mdMD])', s)
    if m:  # Open Key: 1d = C, 1m = Am; +1 = fifth up
        n, l = int(m[1]), m[2].lower()
        if l == 'd':
            return ((7 * (n - 1)) % 12, 'maj')
        return ((9 + 7 * (n - 1)) % 12, 'min')
    m = re.fullmatch(r'([A-Ga-g])\s*([#b♯♭]?)\s*(.*)', s)
    if not m:
        return None
    pc = NOTES[m[1].upper()] + {'#': 1, '♯': 1, 'b': -1, '♭': -1, '': 0}[m[2]]
    rest = m[3].strip().lower()
    if rest in ('m', 'min', 'minor', 'mi', '-'):
        mode = 'min'
    elif rest in ('', 'maj', 'major', 'ma'):
        mode = 'maj'
    else:
        return None
    return (pc % 12, mode)


def name(k):
    return NAMES[k[0]] + ('m' if k[1] == 'min' else '')


def relation(guess, truth):
    """exact / fifth / relative / parallel / other"""
    if guess is None:
        return 'none'
    (gp, gm), (tp, tm) = guess, truth
    if guess == truth:
        return 'exact'
    if gm == tm and (gp - tp) % 12 in (5, 7):
        return 'fifth'
    if gm != tm:
        maj, mnr = (gp, tp) if gm == 'maj' else (tp, gp)
        if (maj - mnr) % 12 == 3:
            return 'relative'
        if gp == tp:
            return 'parallel'
    return 'other'


WEIGHT = {'exact': 1, 'fifth': .5, 'relative': .3, 'parallel': .2, 'other': 0, 'none': 0}
