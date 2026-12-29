"""Kleiner QR-Code-Generator (Byte-Modus, Fehlerkorrektur L, Version 1-5, max. 106 Zeichen)."""

# Version: (Datenwörter, Korrekturwörter)
VERSIONS = {1: (19, 7), 2: (34, 10), 3: (55, 15), 4: (80, 20), 5: (108, 26)}


def _gf_mul(a, b):
    result = 0
    for i in range(7, -1, -1):
        result = (result << 1) ^ ((result >> 7) * 0x11D)
        result ^= ((b >> i) & 1) * a
    return result


def _error_correction(data, count):
    divisor = [0] * (count - 1) + [1]
    root = 1
    for _ in range(count):
        for j in range(count):
            divisor[j] = _gf_mul(divisor[j], root)
            if j + 1 < count:
                divisor[j] ^= divisor[j + 1]
        root = _gf_mul(root, 2)
    remainder = [0] * count
    for byte in data:
        factor = byte ^ remainder.pop(0)
        remainder.append(0)
        for i, coefficient in enumerate(divisor):
            remainder[i] ^= _gf_mul(coefficient, factor)
    return remainder


def matrix(text):
    """Gibt den QR-Code als Liste von Zeilen mit True (dunkel) / False zurück."""
    raw = text.encode("utf-8")
    for version, (capacity, ec_count) in VERSIONS.items():
        if len(raw) + 2 <= capacity:
            break
    else:
        raise ValueError("Text zu lang für den QR-Code")

    bits = "0100" + format(len(raw), "08b") + "".join(format(b, "08b") for b in raw) + "0000"
    data = [int(bits[i:i + 8], 2) for i in range(0, len(bits), 8)]
    while len(data) < capacity:
        data.append(0xEC)
        if len(data) < capacity:
            data.append(0x11)
    codewords = data + _error_correction(data, ec_count)

    size = 17 + 4 * version
    grid = [[None] * size for _ in range(size)]  # None = noch frei für Daten

    def put(x, y, dark):
        grid[y][x] = bool(dark)

    for i in range(size):  # Taktlinien
        put(6, i, i % 2 == 0)
        put(i, 6, i % 2 == 0)
    for cx, cy in ((3, 3), (size - 4, 3), (3, size - 4)):  # Suchmuster
        for dy in range(-4, 5):
            for dx in range(-4, 5):
                if 0 <= cx + dx < size and 0 <= cy + dy < size:
                    put(cx + dx, cy + dy, max(abs(dx), abs(dy)) not in (2, 4))
    if version > 1:  # Ausrichtungsmuster
        c = size - 7
        for dy in range(-2, 3):
            for dx in range(-2, 3):
                put(c + dx, c + dy, max(abs(dx), abs(dy)) != 1)

    # Formatinformation: Fehlerkorrektur L, Maske 0
    fmt = 0b01000
    rem = fmt
    for _ in range(10):
        rem = (rem << 1) ^ ((rem >> 9) * 0x537)
    fmt = (fmt << 10 | rem) ^ 0x5412
    bit = [(fmt >> i) & 1 for i in range(15)]
    for i in range(6):
        put(8, i, bit[i])
    put(8, 7, bit[6])
    put(8, 8, bit[7])
    put(7, 8, bit[8])
    for i in range(9, 15):
        put(14 - i, 8, bit[i])
    for i in range(8):
        put(size - 1 - i, 8, bit[i])
    for i in range(8, 15):
        put(8, size - 15 + i, bit[i])
    put(8, size - 8, True)

    stream = "".join(format(c, "08b") for c in codewords)
    pos = 0
    right = size - 1
    while right >= 1:
        if right == 6:
            right = 5
        for vert in range(size):
            for x in (right, right - 1):
                y = size - 1 - vert if (right + 1) & 2 == 0 else vert
                if grid[y][x] is None:
                    value = stream[pos] == "1" if pos < len(stream) else False
                    pos += 1
                    put(x, y, value ^ ((x + y) % 2 == 0))
        right -= 2
    return grid


def svg(text):
    grid = matrix(text)
    size = len(grid) + 8
    path = "".join(
        "M%d %dh1v1h-1z" % (x + 4, y + 4)
        for y, row in enumerate(grid) for x, dark in enumerate(row) if dark
    )
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" shape-rendering="crispEdges">'
        '<path fill="#fff" d="M0 0h%dv%dH0z"/><path d="%s"/></svg>' % (size, size, size, size, path)
    )
