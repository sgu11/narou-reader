import { useNavigate } from '@tanstack/react-router';
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useInspector } from '@v2/lib/inspector-store';
import { useLibraryIndex } from '@v2/lib/offline-db';
import { themes, usePrefs } from '@v2/lib/prefs';
import { SOURCE_META } from '@v2/lib/covers';
import type { V2ProfileSummary } from '@v2/types/api';

export interface ProfileCommands {
  activeProfile: V2ProfileSummary | null | undefined;
  profiles: V2ProfileSummary[];
  canSwitch: boolean;
  switching: boolean;
  select: (id: string | null) => void;
}

interface Command {
  id: string;
  label: string;
  search?: string;
  detail?: string;
  action: () => void;
}

export function CommandPalette({ profileCommands }: { profileCommands: ProfileCommands }) {
  const { commandPaletteOpen, openCommandPalette, closeCommandPalette, openRegisterDialog } =
    useInspector();
  useEffect(() => {
    const onShortcut = (event: globalThis.KeyboardEvent) => {
      const target = event.target;
      const editing =
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          Boolean(target.closest('input, textarea, select, [role="textbox"]')));
      if (event.isComposing || openRegisterDialog || event.defaultPrevented) return;
      if (
        ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') ||
        (event.key === '/' && !editing && !event.altKey && !event.ctrlKey && !event.metaKey)
      ) {
        event.preventDefault();
        openCommandPalette();
      }
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, [openCommandPalette, openRegisterDialog]);

  return commandPaletteOpen ? (
    <PaletteDialog onClose={closeCommandPalette} profileCommands={profileCommands} />
  ) : null;
}

function PaletteDialog({
  onClose,
  profileCommands,
}: {
  onClose: () => void;
  profileCommands: ProfileCommands;
}) {
  const navigate = useNavigate();
  const { openInspector, setOpenRegisterDialog } = useInspector();
  const { setTheme } = usePrefs();
  const library = useLibraryIndex();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [search, setSearch] = useState('');
  const [index, setIndex] = useState(0);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    inputRef.current?.focus();
    return () => dialog?.close();
  }, []);

  const groups: Array<{ label: string; commands: Command[] }> = [
    {
      label: '탐색',
      commands: [
        { id: 'library', label: '서재로 이동', action: () => void navigate({ to: '/' }) },
        {
          id: 'reader',
          label: '리더에서 계속 읽기',
          action: () => void navigate({ to: '/reader' }),
        },
        {
          id: 'workbench',
          label: '번역실 열기',
          action: () => void navigate({ to: '/workbench' }),
        },
        {
          id: 'ranking',
          label: '실시간 웹소설 랭킹',
          action: () => void navigate({ to: '/ranking' }),
        },
        { id: 'settings', label: '설정 열기', action: () => void navigate({ to: '/settings' }) },
      ],
    },
    {
      label: '인스펙터',
      commands: [
        { id: 'glossary', label: '용어집 인스펙터 열기', action: () => openInspector('glossary') },
        {
          id: 'pipeline',
          label: '번역 대기열 인스펙터 열기',
          action: () => openInspector('pipeline'),
        },
        { id: 'typography', label: '조판 · 글꼴 선택', action: () => openInspector('typo') },
        { id: 'register', label: '서재에 작품 등록', action: () => setOpenRegisterDialog(true) },
      ],
    },
    {
      label: '프로필',
      commands: [
        ...(profileCommands.canSwitch
          ? [{ id: null, name: '게스트' }, ...profileCommands.profiles]
              .filter((profile) => profile.id !== (profileCommands.activeProfile?.id ?? null))
              .map((profile) => ({
                id: `profile-${profile.id ?? 'guest'}`,
                label: `${profile.name} 프로필로 전환`,
                action: () => profileCommands.select(profile.id),
              }))
          : []),
        {
          id: 'profile-settings',
          label: '프로필 설정 열기',
          action: () => void navigate({ to: '/settings', hash: 'settings-profile' }),
        },
      ],
    },
    {
      label: '테마',
      commands: themes.map((theme) => ({
        id: theme.id,
        label: theme.label + ' 테마로 전환',
        search: theme.id,
        action: () => setTheme(theme.id),
      })),
    },
    {
      label: '서재 작품',
      commands: (library.data?.items ?? []).map((novel) => ({
        id: novel.novelId,
        label: novel.titleKo || novel.titleJa,
        search: [
          novel.titleJa,
          novel.authorName,
          novel.sourceId,
          SOURCE_META[novel.sourceType].label,
        ].join(' '),
        detail: `${novel.readEpisodes}/${novel.totalEpisodes}화`,
        action: () => {
          if (novel.currentEpisodeId) {
            void navigate({
              to: '/reader/$episodeId',
              params: { episodeId: novel.currentEpisodeId },
            });
          } else {
            void navigate({ to: '/novels/$novelId', params: { novelId: novel.novelId } });
          }
        },
      })),
    },
  ].map((group) => ({
    ...group,
    commands: group.commands.filter((command) =>
      `${command.label} ${group.label} ${'search' in command ? (command.search ?? '') : ''}`
        .normalize('NFKC')
        .toLocaleLowerCase()
        .includes(search.trim().normalize('NFKC').toLocaleLowerCase())
    ),
  }));

  const items = groups.flatMap((group) => group.commands);
  const activeIndex = items.length ? Math.min(index, items.length - 1) : 0;
  const active = items[activeIndex];
  const optionId = (id: string) => `${listId}-${id}`;

  function run(command: Command) {
    onClose();
    command.action();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!items.length || event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      run(active);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next =
        (activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      setIndex(next);
      document.getElementById(optionId(items[next].id))?.scrollIntoView({ block: 'nearest' });
    }
  }

  let itemIndex = 0;
  return (
    <dialog
      ref={dialogRef}
      className="cmd-bg"
      aria-label="명령 팔레트"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.currentTarget === event.target) onClose();
      }}
    >
      <div className="cmd-box v2-glass-strong">
        <div className="cmd-top">
          <span className="cmd-symbol" aria-hidden="true">
            ⌘
          </span>
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label="작품 또는 명령 검색"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={active ? optionId(active.id) : undefined}
            placeholder="작품, 이동할 화면, 테마 검색…"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setIndex(0);
            }}
            onKeyDown={onKeyDown}
          />
          <button type="button" className="kbd" aria-label="명령 팔레트 닫기" onClick={onClose}>
            ESC
          </button>
        </div>
        <div className="cmd-list" id={listId} role="listbox" aria-label="검색 결과">
          {groups
            .filter((group) => group.commands.length)
            .map((group) => (
              <div role="group" aria-label={group.label} key={group.label}>
                <div className="cmd-group-lbl" aria-hidden="true">
                  {group.label}
                </div>
                {group.commands.map((command) => {
                  const position = itemIndex++;
                  return (
                    <button
                      key={command.id}
                      id={optionId(command.id)}
                      type="button"
                      role="option"
                      tabIndex={-1}
                      aria-selected={activeIndex === position}
                      className="cmd-item"
                      onMouseMove={() => setIndex(position)}
                      onClick={() => run(command)}
                    >
                      <span className="cmd-item-lbl">{command.label}</span>
                      {command.detail ? <span className="kbd tnum">{command.detail}</span> : null}
                    </button>
                  );
                })}
              </div>
            ))}
          {!items.length ? (
            <p className="cmd-empty" role="status">
              일치하는 명령이나 작품이 없습니다.
            </p>
          ) : null}
        </div>
        <div className="cmd-foot">
          <span>↑↓ 이동 · Enter 실행 · ESC 닫기</span>
        </div>
      </div>
    </dialog>
  );
}
