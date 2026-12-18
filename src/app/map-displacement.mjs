const EARTH_RADIUS_M = 6_378_137;
const toRadians = (degrees) => (degrees * Math.PI) / 180;
const toDegrees = (radians) => (radians * 180) / Math.PI;

/**
 * Return a display-only location for an elevated point in an orthorectified view.
 * The returned coordinate must never be written back to the report record.
 * theta is the camera's compass bearing, clockwise from north.
 *
 * @param {readonly [number, number]} lngLat WGS84 longitude and latitude.
 * @param {number} heightM Height above the ground plane in metres.
 * @param {number} thetaDeg Camera bearing, clockwise from north.
 * @param {number} phiDeg Camera elevation above the horizontal plane.
 * @returns {[number, number]} A visual-only WGS84 coordinate.
 */
export function displaceForView(lngLat, heightM, thetaDeg, phiDeg) {
  const [longitude, latitude] = lngLat;
  if (![longitude, latitude, heightM, thetaDeg, phiDeg].every(Number.isFinite)) {
    throw new TypeError("Coordinates, height, and camera angles must be finite numbers.");
  }
  if (longitude < -180 || longitude > 180 || latitude < -90 || latitude > 90) {
    throw new RangeError("lngLat must be a valid WGS84 coordinate.");
  }
  if (heightM < 0) throw new RangeError("heightM must be non-negative.");
  if (phiDeg <= 0 || phiDeg >= 90) throw new RangeError("phiDeg must be between 0 and 90 degrees.");
  if (heightM === 0) return [longitude, latitude];

  const distance = heightM / Math.tan(toRadians(phiDeg));
  const angularDistance = distance / EARTH_RADIUS_M;
  const bearing = toRadians(((thetaDeg % 360) + 360) % 360);
  const lat1 = toRadians(latitude);
  const lng1 = toRadians(longitude);
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angularDistance) +
      Math.cos(lat1) * Math.sin(angularDistance) * Math.cos(bearing),
  );
  const lng2 = lng1 + Math.atan2(
    Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(lat1),
    Math.cos(angularDistance) - Math.sin(lat1) * Math.sin(lat2),
  );
  const normalizedLongitude = ((toDegrees(lng2) + 540) % 360) - 180;
  return [normalizedLongitude, toDegrees(lat2)];
}
