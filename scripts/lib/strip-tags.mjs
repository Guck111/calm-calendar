const TAG = /<[a-z!/?][^<>]*>/gi;
const TAG_START = /<+(?=[a-z!/?])/gi;

export const stripTags = (html) => {
  let text = html;
  for (let previous; previous !== text; ) {
    previous = text;
    text = text.replace(TAG, "");
  }
  return text.replace(TAG_START, "");
};
