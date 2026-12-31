// Where the picture sits in its frame. The still picture and the moving one both follow this, so that one takes the
// place of the other without a jump.

/** The camera: how far it is from the middle of the picture, and how high above it. */
export const CAMERA = { y: 2.1, z: 13 };
const DISTANCE = Math.hypot(CAMERA.y, CAMERA.z);
/** From this width on, the text is on the left and the coin on the right. As in styles.css. */
const WIDE = 821;

/** The part of the frame that is free for the coin, in pixels from its top. */
export interface Room {
  top: number;
  bottom: number;
}

export interface Frame {
  width: number;
  height: number;
  isWide: boolean;
  /** Pixels for one unit of the scene, where the coin is. */
  unit: number;
  /** Where the middle of the scene is, in pixels from the top. */
  middle: number;
  /** What the camera must see from top to bottom, in degrees. */
  angle: number;
}

export function frameOf(width: number, height: number, room?: Room): Frame {
  const isWide = width >= WIDE;
  const { top, bottom } = room ?? { top: 0, bottom: height };
  // On its way from the top to the net, the coin takes up 4.9 units, and the middle of that is 1.75 below the scene's.
  const unit = isWide
    ? Math.min(height / 7.55, width / 8.6)
    : Math.min(Math.max(82, height / 10.54), Math.max(bottom - top, 120) / 4.9, width / 4.5);
  const middle = isWide ? height / 2 : (top + bottom) / 2 - 1.75 * unit;
  const angle = (2 * Math.atan(height / 2 / unit / DISTANCE) * 180) / Math.PI;
  return { width, height, isWide, unit, middle, angle };
}
