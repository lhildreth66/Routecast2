import { decodePolyline } from '../app/utils/polyline';

describe('decodePolyline', () => {
  it('returns an empty array for an empty/undefined string', () => {
    expect(decodePolyline('')).toEqual([]);
  });

  it('decodes the classic Google polyline algorithm example at precision 5', () => {
    // Known encoded/decoded pair from Google's polyline algorithm documentation.
    const encoded = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
    const decoded = decodePolyline(encoded, 5);
    expect(decoded).toEqual([
      [38.5, -120.2],
      [40.7, -120.95],
      [43.252, -126.453],
    ]);
  });

  it('round-trips a simple hand-encoded precision-6 polyline', () => {
    // Two points, encoded at precision 6: (35.0, -100.0) -> (35.001, -100.001)
    // Encoding verified against the standard Google polyline algorithm.
    const points: [number, number][] = [
      [35.0, -100.0],
      [35.001, -100.001],
    ];
    // Manually build the encoded string using the same algorithm (inverse of decodePolyline)
    // to avoid depending on a second library — this also exercises negative deltas.
    function encode(coords: [number, number][], precision = 6): string {
      const factor = Math.pow(10, precision);
      let output = '';
      let prevLat = 0;
      let prevLon = 0;
      for (const [lat, lon] of coords) {
        const lat5 = Math.round(lat * factor);
        const lon5 = Math.round(lon * factor);
        output += encodeValue(lat5 - prevLat) + encodeValue(lon5 - prevLon);
        prevLat = lat5;
        prevLon = lon5;
      }
      return output;
    }
    function encodeValue(value: number): string {
      let v = value < 0 ? ~(value << 1) : value << 1;
      let output = '';
      while (v >= 0x20) {
        output += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
        v >>= 5;
      }
      output += String.fromCharCode(v + 63);
      return output;
    }

    const encoded = encode(points, 6);
    const decoded = decodePolyline(encoded, 6);
    expect(decoded.length).toBe(2);
    expect(decoded[0][0]).toBeCloseTo(35.0, 5);
    expect(decoded[0][1]).toBeCloseTo(-100.0, 5);
    expect(decoded[1][0]).toBeCloseTo(35.001, 5);
    expect(decoded[1][1]).toBeCloseTo(-100.001, 5);
  });

  it('decoding at the wrong precision produces materially different coordinates', () => {
    const encoded = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
    const atCorrectPrecision = decodePolyline(encoded, 5);
    const atWrongPrecision = decodePolyline(encoded, 6);
    expect(atWrongPrecision[0][0]).not.toBeCloseTo(atCorrectPrecision[0][0], 2);
  });

  it('never throws on non-string input (null/undefined/number/object)', () => {
    expect(() => decodePolyline(null as any)).not.toThrow();
    expect(() => decodePolyline(undefined as any)).not.toThrow();
    expect(() => decodePolyline(12345 as any)).not.toThrow();
    expect(() => decodePolyline({ not: 'a string' } as any)).not.toThrow();
    expect(decodePolyline(null as any)).toEqual([]);
    expect(decodePolyline(undefined as any)).toEqual([]);
  });

  it('never throws on a garbage/malformed polyline string', () => {
    const garbageInputs = ['!!!not-a-polyline!!!', '~~~~', '\u0000\u0001\u0002', 'a'.repeat(5000)];
    for (const garbage of garbageInputs) {
      expect(() => decodePolyline(garbage)).not.toThrow();
      expect(Array.isArray(decodePolyline(garbage))).toBe(true);
    }
  });

  it('never throws on a truncated polyline (cut off mid-coordinate)', () => {
    const encoded = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
    const truncated = encoded.slice(0, encoded.length - 3);
    expect(() => decodePolyline(truncated)).not.toThrow();
  });
});
