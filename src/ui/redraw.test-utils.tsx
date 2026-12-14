// Draws a part of a window as main.tsx draws the whole: once more, in place, after the language or a format changes.
import { act, render } from "@testing-library/react";
import { useSyncExternalStore, type ReactNode } from "react";
import { localeVersion, onLocaleChange } from "../shared/i18n";

const follow = (redraw: () => void) => onLocaleChange(() => act(redraw));

const Redrawn = ({ draw }: { draw: () => ReactNode }) => {
  useSyncExternalStore(follow, () => localeVersion);
  return <>{draw()}</>;
};

export const renderRedrawn = (draw: () => ReactNode) => render(<Redrawn draw={draw} />);
