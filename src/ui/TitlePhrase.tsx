type Props = { phrase: (title: string) => string; title: string; className?: string };

/** A phrase of the app with a title in it: the title reads in its own direction, from its own beginning */
export const TitlePhrase = ({ phrase, title, className }: Props) => {
  const [before, after] = phrase("\n").split("\n");
  return (
    <>
      {before}
      <bdi className={className}>{title}</bdi>
      {after}
    </>
  );
};
