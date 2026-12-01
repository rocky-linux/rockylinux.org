import type { ComponentProps } from "react";
import { act, fireEvent, render, screen } from "test-utils";

import TabsClient from "../TabsClient";

// Mirror Next: search params follow the live URL, so a pushState shows up on
// the next render.
jest.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => "/download",
}));

jest.mock("@/utils/architectureDetection", () => ({
  detectArchitecture: () => "x86_64",
}));

// The cards aren't under test and pull in their own dependencies.
jest.mock("../DefaultImage/Card", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("../CloudImage/Card", () => ({
  __esModule: true,
  default: () => null,
}));

type Props = ComponentProps<typeof TabsClient>;

const TAB_NAMES: Record<string, string> = {
  x86_64: "AMD/Intel (x86_64)",
  aarch64: "ARM (aarch64)",
  ppc64le: "PowerPC (ppc64le)",
};

const architectures: Props["architectures"] = {
  x86_64: { versions: [] },
  aarch64: { versions: [] },
  ppc64le: { versions: [] },
};

const translations: Props["translations"] = {
  tabs: TAB_NAMES,
  tabsShortened: TAB_NAMES,
  selectArchitecture: "Select architecture",
  cards: {
    defaultImages: {
      title: "Default Images",
      tooltips: { dvd: "", boot: "", minimal: "", buttonLabel: "" },
      downloadOptions: { dvd: "", boot: "", minimal: "" },
      torrent: "",
      checksum: "",
      baseOs: "",
      archived: "",
      checksums: "",
    },
    cloudImages: { title: "", downloadOptions: { qcow2: "" } },
    container: {
      title: "",
      downloadOptions: { fullImage: "", minimalImage: "" },
    },
    liveImages: { title: "", downloadOptions: {} },
    rpiImages: { title: "", download: "", readMe: "" },
    wslImages: { title: "" },
    visionfive2Images: { title: "", download: "", readMe: "" },
  },
};

const tab = (arch: string) =>
  screen.getByRole("tab", { name: TAB_NAMES[arch] });

const archInUrl = () => new URLSearchParams(window.location.search).get("arch");

/**
 * Presses the left mouse button on a tab and focuses it in a single batch, so
 * React does not re-render between the two events. That's how a real click
 * behaves once the router applies its URL sync inside the transition (Next
 * 16.4+), and it's the order in which Radix calls `onValueChange` twice.
 */
const clickWithoutRenderBetween = (el: HTMLElement) => {
  act(() => {
    fireEvent.mouseDown(el, { button: 0 });
    fireEvent.focus(el);
  });
};

describe("TabsClient architecture history", () => {
  let pushState: jest.SpyInstance;

  beforeEach(() => {
    window.history.replaceState(null, "", "/download?arch=x86_64");
    pushState = jest.spyOn(window.history, "pushState");
  });

  afterEach(() => {
    pushState.mockRestore();
  });

  it("adds one history entry when mousedown and focus both fire before a re-render", () => {
    render(
      <TabsClient
        architectures={architectures}
        translations={translations}
      />
    );

    clickWithoutRenderBetween(tab("aarch64"));

    expect(pushState).toHaveBeenCalledTimes(1);
    expect(archInUrl()).toBe("aarch64");
    expect(tab("aarch64")).toHaveAttribute("aria-selected", "true");
  });

  it("adds one history entry per tab when switching through several", () => {
    render(
      <TabsClient
        architectures={architectures}
        translations={translations}
      />
    );

    clickWithoutRenderBetween(tab("aarch64"));
    clickWithoutRenderBetween(tab("ppc64le"));

    expect(pushState).toHaveBeenCalledTimes(2);
    expect(pushState.mock.calls.map(([, , url]) => url)).toEqual([
      "/download?arch=aarch64",
      "/download?arch=ppc64le",
    ]);
  });
});
