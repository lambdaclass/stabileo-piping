import { getPipeOdM } from "./pipe-od.ts";

// Selected raised-face weld-neck reference dimensions in mm, for illustration only.
// LFP, Dimensions of weld neck flanges, pp. 1, 2 and 4. See FLANGE_ENGINEERING_1.md.
// OD, minimum thickness, length, hub OD, face OD, hole count, drill, bolt circle.
type Dimensions = [number, number, number, number, number, number, number, number];
const reference: Record<string, Dimensions> = {
  "50/150": [150, 17.5, 62, 78, 92.1, 4, 19.1, 120.7],
  "80/150": [190, 22.3, 68, 108, 127, 4, 19.1, 152.4],
  "100/150": [230, 22.3, 75, 135, 157.2, 8, 19.1, 190.5],
  "150/150": [280, 23.9, 87, 192, 215.9, 8, 22.4, 241.3],
  "200/150": [345, 27, 100, 246, 269.9, 8, 22.4, 298.5],
  "50/300": [165, 20.7, 68, 84, 92.1, 8, 19, 127],
  "80/300": [210, 27, 78, 117, 127, 8, 22.3, 168.3],
  "100/300": [255, 30.2, 84, 146, 157.2, 8, 22.3, 200],
  "150/300": [320, 35, 97, 206, 215.9, 12, 22.3, 269.9],
  "200/300": [380, 39.7, 110, 260, 269.9, 12, 25.4, 330.2],
  "50/600": [165, 25.4, 73, 84, 92.1, 8, 19, 127],
  "80/600": [210, 31.8, 83, 117, 127, 8, 22.3, 168.3],
  "100/600": [275, 38.1, 102, 152, 157.2, 8, 25.4, 215.9],
  "150/600": [355, 47.7, 117, 222, 215.9, 12, 28.4, 292.1],
  "200/600": [420, 55.6, 133, 273, 269.9, 12, 31.8, 349.2],
};

export function jointProfile(dn: number, cls: string, schematic = false) {
  const rating = cls.replace(/^class/, "");
  const dims = !schematic && reference[dn + "/" + rating];
  // Use a single generic model outside the reference set. Never substitute a class.
  const [od, thickness, length, hub, face, count, hole, circle] = dims || [300, 30, 95, 184, 200, 8, 22, 254];
  const pipe = dims ? getPipeOdM(dn) * 1000 : 158;
  return {
    dn,
    rating,
    reference: !!dims,
    od,
    thickness,
    length,
    hub,
    face,
    count,
    hole,
    circle,
    pipe,
    raised: dims && rating === "600" ? 7 : 2,
  };
}
export type JointProfile = ReturnType<typeof jointProfile>;
