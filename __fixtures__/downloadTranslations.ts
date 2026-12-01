import type { DownloadTranslations } from "@/types/downloads";

/**
 * Download-card translations for tests. Labels are short, recognisable
 * stand-ins, so assertions can match the labels the processor builds.
 */
export const downloadTranslations = {
  tabs: {},
  tabsShortened: {},
  cards: {
    defaultImages: {
      title: "Default Images",
      tooltips: { dvd: "", boot: "", minimal: "", buttonLabel: "" },
      downloadOptions: { dvd: "DVD ISO", boot: "Boot ISO", minimal: "Minimal" },
      torrent: "Torrent",
      checksum: "CHECKSUM",
      baseOs: "BaseOS",
      archived: "Archived",
      checksums: "CHECKSUMS",
    },
    cloudImages: { title: "Cloud", downloadOptions: { qcow2: "QCOW2" } },
    container: {
      title: "Container",
      downloadOptions: { fullImage: "Full", minimalImage: "Minimal" },
    },
    liveImages: {
      title: "Live",
      downloadOptions: { gnome: "GNOME", kde: "KDE" },
    },
    rpiImages: { title: "RPi", download: "RPi Image", readMe: "README" },
    wslImages: { title: "WSL", download: "WSL Image", readMe: "README" },
    visionfive2Images: {
      title: "VisionFive 2",
      download: "VF2 Image",
      readMe: "README",
    },
  },
} satisfies DownloadTranslations;
