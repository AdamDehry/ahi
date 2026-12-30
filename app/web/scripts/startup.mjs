/** The iPhones that get a still for the first moment of opening: width and height in points, and dots per point. One with no still here opens as it did. */
export const IPHONES = [
  [440, 956, 3], [420, 912, 3], [402, 874, 3], [430, 932, 3], [393, 852, 3], [428, 926, 3],
  [390, 844, 3], [414, 896, 3], [414, 896, 2], [375, 812, 3], [375, 667, 2],
];
/** Where the set lives. A changed icon takes a new folder: a phone that has the old address keeps the old picture. */
export const SET = "original-1";
export const still = ([w, h, x]) => `/${SET}/start-${w * x}x${h * x}.png`;
