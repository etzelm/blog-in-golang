// Stored listing photos can be several megabytes; the server sends them at
// the width they are drawn (GET /realtor/photo). Other addresses, like the
// test data's, are used as they are.
const STORED = 'https://files.mitchelletzel.com/media/';
// A visitor gets this stand-in for a stored photo whose address names its
// owner; the server sends the photo behind it.
const STAND_IN = '/realtor/photo?id=';
export const PHOTO_WIDTHS = [480, 800, 1200];

const isStandIn = (src) => typeof src === 'string' && src.startsWith(STAND_IN);

export const isStored = (src) => isStandIn(src) || (typeof src === 'string' && src.startsWith(STORED));

export const photoAt = (src, width) => {
  if (isStandIn(src)) return `${src}&w=${width}`;
  return isStored(src) ? `/realtor/photo?w=${width}&src=${encodeURIComponent(src)}` : src;
};

// srcSet for an <img>, or undefined when the photo is not a stored one.
export const photoSrcSet = (src) =>
  isStored(src) ? PHOTO_WIDTHS.map((w) => `${photoAt(src, w)} ${w}w`).join(', ') : undefined;
