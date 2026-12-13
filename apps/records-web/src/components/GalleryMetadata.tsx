import { useState } from "react";

import type { GalleryCard } from "../api/gallery";
import type { AvatarRef } from "../api/types";
import { galleryCollectorName, galleryRarityAriaLabel, galleryRarityLabel } from "../lib/gallery";
import commonStyles from "../styles/common.module.css";
import styles from "../styles/gallery.module.css";
import { Avatar } from "./Avatar";

export function GalleryCollectorIcon({ avatar }: { readonly avatar: AvatarRef | null }) {
  return (
    <span className={styles.metadataAvatar} aria-hidden="true">
      <Avatar
        avatar={
          avatar
            ? { ...avatar, alt: "" }
            : { kind: "placeholder", alt: "", fallbackVariant: "cyan" }
        }
      />
    </span>
  );
}

export function GalleryCollector({ card }: { readonly card: GalleryCard }) {
  const name = galleryCollectorName(card);
  return (
    <span className={styles.metadata} title={name}>
      <GalleryCollectorIcon avatar={card.collector?.avatar ?? null} />
      <span className={styles.metadataText}>{name}</span>
    </span>
  );
}

export function GallerySchoolIcon({ logo }: { readonly logo: string | undefined }) {
  const [failedLogo, setFailedLogo] = useState<string>();
  return (
    <span className={styles.schoolIcon} aria-hidden="true">
      {logo && failedLogo !== logo ? (
        <img src={logo} alt="" decoding="async" onError={() => setFailedLogo(logo)} />
      ) : (
        <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
          <path d="m2 8 8-5 8 5M4 8v8h12V8m-8 8v-5h4v5M9 7h2" />
        </svg>
      )}
    </span>
  );
}

export function GallerySchool({
  id,
  schoolName,
  logo,
}: {
  readonly id?: string;
  readonly schoolName: string;
  readonly logo: string | undefined;
}) {
  return (
    <span className={styles.metadata} id={id} title={schoolName}>
      <GallerySchoolIcon logo={logo} />
      <span className={styles.metadataText}>{schoolName}</span>
    </span>
  );
}

export function GalleryRarity({ rarity }: { readonly rarity: GalleryCard["rarity"] }) {
  return (
    <>
      <span className={commonStyles.visuallyHidden}>{galleryRarityAriaLabel(rarity)}</span>
      <span aria-hidden="true">{galleryRarityLabel(rarity)}</span>
    </>
  );
}
