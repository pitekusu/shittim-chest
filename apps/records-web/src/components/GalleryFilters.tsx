import { CSPProvider } from "@base-ui/react/csp-provider";
import { useRef, useState } from "react";

import type { GalleryCollectionCard } from "../api/gallery";
import {
  galleryCollectionSchool,
  galleryPerformers,
  galleryRarityAriaLabel,
  galleryRarityLabel,
  gallerySorts,
  type GalleryCollectionEntry,
} from "../lib/gallery";
import { personaAvatars } from "../lib/personaAvatars";
import book from "../styles/book.module.css";
import common from "../styles/common.module.css";
import styles from "../styles/galleryFilters.module.css";
import { AvatarSelect, type AvatarSelectOption } from "./AvatarSelect";
import { GallerySchoolIcon } from "./GalleryMetadata";

const allOption = { value: "all", label: "すべて", avatar: null } as const;
const unavailableOptions = [{ ...allOption, label: "—" }];
const menuClassName = `${book.volume} ${styles.options}`;
const sorts = Object.entries(gallerySorts).map(([value, label]) => ({
  value,
  label,
  avatar: null,
}));
const rarities = ([1, 2, 3, 4, 0] as const).map((rarity) => ({
  value: String(rarity),
  label: galleryRarityLabel(rarity),
  valueAriaLabel: galleryRarityAriaLabel(rarity),
  avatar: null,
}));

export const performers = (
  Object.keys(galleryPerformers) as GalleryCollectionCard["performer"][]
).map((value) => ({
  value,
  label: galleryPerformers[value],
  avatar: { ...personaAvatars[value], alt: "" },
}));

function GalleryCheckbox({
  checked,
  label,
  onChange,
}: {
  readonly checked: boolean;
  readonly label: string;
  readonly onChange: (value: string) => void;
}) {
  const [input, setInput] = useState({ query: checked, checked });
  if (input.query !== checked) setInput({ query: checked, checked });

  return (
    <label className={styles.acquiredFilter}>
      <input
        type="checkbox"
        aria-label={`${label}のみ表示`}
        checked={input.checked}
        onChange={(event) => {
          const next = event.currentTarget.checked;
          setInput({ query: checked, checked: next });
          onChange(next ? "1" : "");
        }}
      />
      <span>
        {label}
        <span className={styles.checkSuffix}>のみ表示</span>
      </span>
    </label>
  );
}

export function GalleryFilters({
  entries,
  ready,
  requesters,
  schoolLogos,
  filters,
  onChange,
  onReset,
  resultCount,
}: {
  readonly entries: readonly GalleryCollectionEntry[];
  readonly ready: boolean;
  readonly requesters: readonly AvatarSelectOption<string>[];
  readonly schoolLogos: Readonly<Record<string, string>>;
  readonly filters: URLSearchParams;
  readonly resultCount: number | undefined;
  readonly onReset: (() => void) | undefined;
  readonly onChange: (key: string, value: string) => void;
}) {
  const search = useRef<HTMLInputElement>(null);
  const nameQuery = filters.get("q") ?? "";
  const [nameInput, setNameInput] = useState({ query: nameQuery, value: nameQuery });
  const composingName = useRef(false);
  if (nameInput.query !== nameQuery) {
    setNameInput({ query: nameQuery, value: nameQuery });
  }
  const changeName = (value: string) => {
    setNameInput({ query: nameQuery, value });
    // Replacing the URL during composition interrupts the IME's input session.
    if (!composingName.current && value !== nameQuery) onChange("q", value);
  };
  const schools = new Set<string>();
  for (const entry of entries) {
    const name = galleryCollectionSchool(entry);
    if (name) schools.add(name);
  }
  const schoolOptions: AvatarSelectOption<string>[] = [...schools]
    .sort((left, right) => left.localeCompare(right, "ja"))
    .map((school) => ({
      value: school,
      label: school,
      avatar: null,
      icon: <GallerySchoolIcon logo={schoolLogos[school]} />,
    }));
  const sections = [
    { key: "school", label: "学校", options: [allOption, ...schoolOptions] },
    { key: "rarity", label: "レア度", options: [allOption, ...rarities] },
    { key: "performer", label: "着用者", options: [allOption, ...performers] },
    { key: "requester", label: "依頼者", options: [allOption, ...requesters] },
  ];
  const list = filters.get("view") === "list";
  return (
    <CSPProvider disableStyleElements>
      <fieldset className={styles.filters} aria-label="生徒図鑑の表示条件">
        <div className={styles.fields}>
          <label className={styles.searchField}>
            <span className={common.visuallyHidden}>生徒名・衣装名を検索</span>
            <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20">
              <circle cx="10" cy="10" r="6.75" />
              <path d="m15 15 6 6" />
            </svg>
            <input
              type="search"
              ref={search}
              value={nameInput.value}
              onChange={(event) => changeName(event.currentTarget.value)}
              onCompositionStart={() => {
                composingName.current = true;
              }}
              onCompositionEnd={(event) => {
                composingName.current = false;
                changeName(event.currentTarget.value);
              }}
              placeholder="生徒名・衣装名を検索"
            />
          </label>
          {sections.map(({ key, label, options }) => {
            const disabled = !ready && (key === "school" || key === "requester");
            const choices = disabled ? unavailableOptions : options;
            const selected = filters.get(key);
            const value =
              choices.find((option) => option.value === selected)?.value ?? allOption.value;
            return (
              <div
                key={key}
                className={styles.selectField}
                data-selected={value !== allOption.value || undefined}
              >
                <AvatarSelect
                  label={label}
                  disabled={disabled}
                  options={choices}
                  value={value}
                  onChange={(next) => onChange(key, next === allOption.value ? "" : next)}
                  inline
                  animatedChevron
                  positionerClassName={menuClassName}
                />
              </div>
            );
          })}
        </div>
        <div className={styles.actions}>
          <div className={styles.filterChecks}>
            <GalleryCheckbox
              checked={filters.get("acquired") === "1"}
              label="獲得済み"
              onChange={(value) => onChange("acquired", value)}
            />
            <GalleryCheckbox
              checked={filters.get("duplicates") === "1"}
              label="2枚以上の生徒"
              onChange={(value) => onChange("duplicates", value)}
            />
          </div>
          <span className={styles.matches} aria-live="polite">
            {onReset &&
              resultCount !== undefined &&
              `${resultCount.toLocaleString("ja-JP")}人が該当`}
          </span>
          <div className={styles.presentation}>
            <AvatarSelect
              label="並べ替え"
              value={
                sorts.find((option) => option.value === filters.get("sort"))?.value ?? "commonest"
              }
              options={sorts}
              onChange={(next) => onChange("sort", next)}
              inline
              animatedChevron
              positionerClassName={menuClassName}
            />
            <fieldset className={styles.views} aria-label="表示形式">
              <button
                type="button"
                aria-label="カード表示"
                title="カード表示"
                aria-pressed={!list}
                onClick={() => {
                  if (list) onChange("view", "");
                }}
              >
                <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20">
                  <path d="M2 2h6v6H2zM12 2h6v6h-6zM2 12h6v6H2zM12 12h6v6h-6z" />
                </svg>
              </button>
              <button
                type="button"
                aria-label="リスト表示"
                title="リスト表示"
                aria-pressed={list}
                onClick={() => {
                  if (!list) onChange("view", "list");
                }}
              >
                <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20">
                  <path d="M2 4h3m3 0h10M2 10h3m3 0h10M2 16h3m3 0h10" />
                </svg>
              </button>
            </fieldset>
          </div>
          <button
            type="button"
            className={styles.reset}
            disabled={!onReset}
            onClick={() => {
              search.current?.focus();
              onReset?.();
            }}
          >
            絞り込みを解除
          </button>
        </div>
      </fieldset>
    </CSPProvider>
  );
}
