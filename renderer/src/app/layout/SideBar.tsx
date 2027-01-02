import { useRef, useState, useSyncExternalStore } from 'react';
import { getAppThemeSnapshot, subscribeAppTheme, changeAppTheme, getResolvedAppTheme } from '../../services/appTheme';
import { settingsStore } from '../../store/settingsStore';
import { showErrorMessage } from '../../store/notificationStore';
import { subscribeDomain, getDomainRevision } from '../../store/domainReactivity';
import { store } from '../../store/projectStore';
import { ThemeSwitch } from '../components/ThemeSwitch';
import { t } from '@/i18n';
import { IconSymbol } from '../components/IconSymbol';
import { InteractiveLogo } from '../components/InteractiveLogo';
import { ProjectCover } from '../components/ProjectCover';
import { projectLibraryController } from '../adapters/projectLibraryAdapter';
import { type NavigationItem, applicationItems } from '../constants/navigation';
import { type AppRoute, useAppStore } from '../store/appStore';

interface SidebarProject {
  name?: string;
  filePath?: string;
  coverSource?: string;
  createdAt?: string | number;
  updatedAt?: string | number;
  lastOpenedAt?: string | number;
}

function projectRecency(project: SidebarProject) {
  const value = project.lastOpenedAt || project.updatedAt || project.createdAt;
  const time = typeof value === 'number' ? value : Date.parse(value || '');
  return Number.isFinite(time) ? time : 0;
}

function sidebarProjects(projects: unknown): SidebarProject[] {
  if (!Array.isArray(projects)) return [];
  return (projects as SidebarProject[])
    .filter((project) => typeof project?.filePath === 'string' && project.filePath)
    .sort((left, right) => projectRecency(right) - projectRecency(left));
}

interface SideBarProps {
  onSettings: () => void;
  onUpdate: () => void;
  onToggleSidebar: () => void;
  onNavigationBlocked?: (() => void) | undefined;
  previewOpen: boolean;
  previewClosing: boolean;
  onPreviewOpenChange: (open: boolean) => void;
}

export function SideBar({
  onSettings,
  onUpdate,
  onToggleSidebar,
  onNavigationBlocked,
  previewOpen,
  previewClosing,
  onPreviewOpenChange,
}: SideBarProps) {
  useSyncExternalStore(subscribeAppTheme, getAppThemeSnapshot, getAppThemeSnapshot);
  useSyncExternalStore(subscribeDomain, getDomainRevision, getDomainRevision);
  const themeLabel = t('settings.theme');
  const route = useAppStore((state) => state.route);
  const collapsed = useAppStore((state) => state.sidebarCollapsed);
  const setRoute = useAppStore((state) => state.setRoute);
  const [openingPath, setOpeningPath] = useState<string | null>(null);
  const opening = useRef(false);
  const iconRail = collapsed && !previewOpen;
  const pinnedOpen = !collapsed;
  const projects = sidebarProjects(store.recentProjects);

  function navigate(nextRoute: AppRoute) {
    if (!setRoute(nextRoute)) onNavigationBlocked?.();
  }

  function navItem(item: NavigationItem) {
    return (
      <button
        key={item.id}
        className={`side-item${route === item.id ? ' active' : ''}`}
        title={iconRail ? item.label : undefined}
        onClick={() => navigate(item.id)}
      >
        <IconSymbol name={item.icon} />
        <span>{item.label}</span>
      </button>
    );
  }

  const applicationNavigation = <div className="side-list">{applicationItems.map((item) => navItem(item))}</div>;

  async function openProject(filePath: string) {
    if (opening.current) return;
    opening.current = true;
    setOpeningPath(filePath);
    try {
      await projectLibraryController.openProject(filePath);
    } catch (error) {
      showErrorMessage(error instanceof Error ? error.message : String(error), t('project.openFailed'));
    } finally {
      opening.current = false;
      setOpeningPath(null);
    }
  }

  // 最近工程按「项目 / 未分组」分组展示，只在侧栏展开时出现。
  const projectNavigation = projects.length ? (
    <nav className="side-projects" aria-label={t('ui.SideBar.projects.title')}>
      <div className="side-projects-title">{t('ui.SideBar.projects.title')}</div>
      <div className="side-projects-group">{t('ui.SideBar.projects.ungrouped')}</div>
      <div className="side-list side-project-list">
        {projects.map((item) => {
          const filePath = String(item.filePath);
          const name = item.name || t('ui.ProjectCard.text.060f1435');
          const current = filePath === store.filePath;
          return (
            <button
              key={filePath}
              type="button"
              className={`side-item side-project-item${current ? ' active' : ''}`}
              title={name}
              aria-current={current ? 'true' : undefined}
              aria-busy={openingPath === filePath || undefined}
              disabled={openingPath === filePath}
              onClick={() => void openProject(filePath)}
            >
              <ProjectCover source={item.coverSource || ''} revision={String(item.updatedAt || '')} compact />
              <span className="side-item-label">{name}</span>
            </button>
          );
        })}
      </div>
    </nav>
  ) : null;

  // 技能库和项目库都不依赖已打开的工程，共用同一组顶层入口。
  const projectScopedNavigation = (
    <div className="side-list">
      <button
        className={`side-item${route === 'projects' ? ' active' : ''}`}
        title={t('ui.ProjectScopeHeader.text.79b705bd')}
        onClick={() => navigate('projects')}
      >
        <IconSymbol name="folder" />
        <span>{t('ui.ProjectScopeHeader.text.79b705bd')}</span>
      </button>
    </div>
  );

  return (
    <div
      className={`sidebar-shell${iconRail ? ' collapsed' : ''}${
        previewOpen && !previewClosing ? ' preview-open' : ''
      }${previewClosing ? ' preview-closing' : ''}${pinnedOpen ? ' pinned-open' : ''}`}
      onMouseEnter={() => {
        if (collapsed) onPreviewOpenChange(true);
      }}
      onMouseLeave={() => {
        if (collapsed) onPreviewOpenChange(false);
      }}
    >
      <aside className="sidebar">
        <div className="sidebar-brand" title="Shotloom">
          <InteractiveLogo src="./shotloom-logo.png" />
          <span className="sidebar-brand-copy">
            <strong>Shotloom</strong>
          </span>
        </div>
        <div className="sidebar-content">
          {projectScopedNavigation}
          {applicationNavigation}
          {!iconRail && projectNavigation}
        </div>
        <footer className="sidebar-footer">
          <div className="sidebar-theme-row">
            <button
              className="sidebar-theme-label"
              type="button"
              title={themeLabel}
              aria-label={themeLabel}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                void changeAppTheme(getResolvedAppTheme() === 'dark' ? 'light' : 'dark', {
                  x: rect.x + rect.width / 2,
                  y: rect.y + rect.height / 2,
                }).catch((error) => showErrorMessage(String(error), themeLabel));
              }}
            >
              <IconSymbol name="palette" />
              <span>{t('settings.themeLabel')}</span>
            </button>
            {!iconRail && (
              <ThemeSwitch
                value={settingsStore.themePreference}
                onChange={(themePreference, origin) => {
                  void changeAppTheme(themePreference, origin).catch((error) =>
                    showErrorMessage(String(error), themeLabel),
                  );
                }}
              />
            )}
          </div>
          <button type="button" title={t('ui.SideBar.title.a6df3858')} onClick={onUpdate}>
            <IconSymbol name="package" />
            <span>{t('ui.SideBar.title.a6df3858')}</span>
          </button>
          <button type="button" title={t('ui.SideBar.title.7debf9cb')} onClick={onSettings}>
            <IconSymbol name="settings" />
            <span>{t('ui.SideBar.title.7debf9cb')}</span>
          </button>
        </footer>
      </aside>
      {(!collapsed || previewOpen) && (
        <button
          className="sidebar-toggle"
          type="button"
          title={collapsed ? t('ui.SideBar.text.71eb990b') : t('ui.SideBar.text.761fe9aa')}
          aria-label={collapsed ? t('ui.SideBar.text.71eb990b') : t('ui.SideBar.text.761fe9aa')}
          onClick={() => {
            onToggleSidebar();
          }}
        >
          <svg className="sidebar-visibility-icon" viewBox="0 0 18 18" aria-hidden="true">
            <rect className="sidebar-visibility-frame" x="1.25" y="2.25" width="15.5" height="13.5" rx="3" />
            <rect className="sidebar-visibility-fill" x="2.75" y="3.75" width="5.25" height="10.5" rx="1.5" />
          </svg>
        </button>
      )}
    </div>
  );
}
