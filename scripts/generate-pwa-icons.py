from pathlib import Path
import struct
import zlib


BACKGROUND = (245, 241, 232, 255)
FOREGROUND = (61, 53, 46, 255)


def png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    payload = chunk_type + data
    return (
        struct.pack(">I", len(data))
        + payload
        + struct.pack(">I", zlib.crc32(payload) & 0xFFFFFFFF)
    )


def draw_icon(size: int) -> bytes:
    scale = 2
    canvas_size = size * scale
    pixels = bytearray(BACKGROUND * (canvas_size * canvas_size))

    def stroke(points: list[tuple[float, float]]) -> None:
        scaled = [
            (x * canvas_size, y * canvas_size)
            for x, y in points
        ]
        radius = size * 0.036 * scale
        radius_squared = radius * radius

        for start, end in zip(scaled, scaled[1:]):
            x0, y0 = start
            x1, y1 = end
            dx = x1 - x0
            dy = y1 - y0
            length_squared = dx * dx + dy * dy
            min_x = max(0, int(min(x0, x1) - radius))
            max_x = min(canvas_size - 1, int(max(x0, x1) + radius))
            min_y = max(0, int(min(y0, y1) - radius))
            max_y = min(canvas_size - 1, int(max(y0, y1) + radius))

            for y in range(min_y, max_y + 1):
                for x in range(min_x, max_x + 1):
                    if length_squared == 0:
                        nearest_x, nearest_y = x0, y0
                    else:
                        progress = max(
                            0,
                            min(
                                1,
                                ((x - x0) * dx + (y - y0) * dy)
                                / length_squared,
                            ),
                        )
                        nearest_x = x0 + progress * dx
                        nearest_y = y0 + progress * dy

                    distance_squared = (
                        (x - nearest_x) ** 2 + (y - nearest_y) ** 2
                    )
                    if distance_squared <= radius_squared:
                        offset = (y * canvas_size + x) * 4
                        pixels[offset : offset + 4] = bytes(FOREGROUND)

    stroke(
        [
            (0.5, 0.32),
            (0.5, 0.255),
            (0.53, 0.21),
            (0.57, 0.205),
            (0.6, 0.235),
            (0.595, 0.265),
            (0.56, 0.29),
            (0.5, 0.32),
        ]
    )
    stroke([(0.5, 0.32), (0.19, 0.57), (0.81, 0.57), (0.5, 0.32)])

    rows = bytearray()
    for y in range(size):
        rows.append(0)
        for x in range(size):
            samples = [
                pixels[((y * scale + dy) * canvas_size + x * scale + dx) * 4 :
                       ((y * scale + dy) * canvas_size + x * scale + dx) * 4 + 4]
                for dy in range(scale)
                for dx in range(scale)
            ]
            rows.extend(
                sum(sample[channel] for sample in samples) // len(samples)
                for channel in range(4)
            )

    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + png_chunk(b"IHDR", header)
        + png_chunk(b"IDAT", zlib.compress(bytes(rows), level=9))
        + png_chunk(b"IEND", b"")
    )


def main() -> None:
    icon_directory = Path(__file__).resolve().parents[1] / "public" / "icons"
    icon_directory.mkdir(parents=True, exist_ok=True)

    for size in (192, 512):
        (icon_directory / f"icon-{size}.png").write_bytes(draw_icon(size))


if __name__ == "__main__":
    main()
