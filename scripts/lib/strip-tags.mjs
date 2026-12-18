const TAG = /<[^<>]*>/g;

export const stripTags = (html) => {
  let text = html;
  for (let previous; previous !== text; ) {
    previous = text;
    text = text.replace(TAG, "");
  }
  return text.replace(/[<>]/g, "");
};
