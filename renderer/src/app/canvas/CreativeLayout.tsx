import { createContext, createElement, useContext, useEffect, useInsertionEffect, useReducer, useState, type ReactNode } from "react";
import { Spin } from "antd";
import { desktopApi } from "../../services/desktopApi";
import { creativeEntry } from "../../store/creativePluginStore";
import { IconSymbol, type IconName } from "../components/IconSymbol";

type Part = string | { tag: string; props?: Record<string, string | boolean>; children?: Part[] };
type Machine = { initial: string; events: Record<string, string | Record<string, string>> };
type Layout = { $states: Record<string, Machine>; [name: string]: Part | Record<string, Machine> };
const LayoutContext = createContext<Layout | null>(null);
const tags = new Set([
  "section",
  "div",
  "header",
  "footer",
  "button",
  "label",
  "span",
  "small",
  "strong",
  "aside",
  "i",
  "b",
  "p",
  "h3",
  "ul",
  "li",
  "input",
]);
type Resource = { templates: Layout; styles: string };
const resources = new Map<string, Promise<Resource>>();
const sheets = new Map<string, { element: HTMLStyleElement; users: number }>();

async function loadWebLayout(source: string, web: string): Promise<Resource> {
  const [layout, css] = await Promise.all([fetch(source), fetch(`./${web}/layout.css`)]);
  for (const response of [layout, css]) {
    if (!response.ok) throw new Error(`${response.url}: HTTP ${response.status}`);
  }
  return { templates: await layout.json(), styles: await css.text() };
}

export function CreativeLayout({ id, web, children }: { id: string; web: string; children: ReactNode }) {
  const desktop = desktopApi.creativePlugins.supported;
  const source = desktop ? creativeEntry(id, "layout") : `./${web}/layout.json`;
  const [layout, setLayout] = useState<Resource>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!source) return;
    let active = true;
    const request =
      resources.get(source) ??
      (desktop
        ? (desktopApi.creativePlugins.manage("layout", id) as Promise<Resource>)
        : loadWebLayout(source, web));
    resources.set(source, request);
    void request.then(
      (value) => {
        if (active) setLayout(value);
      },
      (cause) => {
        resources.delete(source);
        if (active) setError(String(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [desktop, id, source, web]);
  useInsertionEffect(() => {
    if (!source || !layout) return;
    let sheet = sheets.get(source);
    if (!sheet) {
      const element = document.createElement("style");
      element.dataset.creativeLayout = source;
      element.textContent = layout.styles;
      document.head.append(element);
      sheet = { element, users: 0 };
      sheets.set(source, sheet);
    }
    sheet.users++;
    return () => {
      if (--sheet.users === 0) {
        sheet.element.remove();
        sheets.delete(source);
        resources.delete(source);
      }
    };
  }, [source, layout]);
  if (!source || error) return <span role="alert">{error || `${id}: layout unavailable`}</span>;
  if (!layout) return <Spin />;
  if (!layout.templates?.$states) return <span role="alert">{id}: 请更新创作插件，当前布局缺少交互配置。</span>;
  return (
    <LayoutContext.Provider value={layout.templates}>
      {children}
    </LayoutContext.Provider>
  );
}

export function useCreativeState(name: string) {
  const machine = useContext(LayoutContext)?.$states?.[name];
  return useReducer((state: string, event: string) => {
    const target = machine?.events?.[event];
    const next = typeof target === "string" ? target : target?.[state];
    return typeof next === "string" ? next : state;
  }, machine?.initial ?? "");
}

export function useCreativeLayout() {
  const templates = useContext(LayoutContext);
  return (name: string, bindings: Record<string, unknown>): ReactNode => {
    const template = templates?.[name];
    if (!template || name === "$states") return null;
    const render = (part: Part, index: number): ReactNode => {
      if (typeof part === "string")
        return part.startsWith("$") ? (bindings[part.slice(1)] as ReactNode) : part;
      if (part.tag === "icon")
        return <IconSymbol key={index} name={String(part.props?.name) as IconName} aria-hidden />;
      if (!tags.has(part.tag)) return null;
      const props: Record<string, unknown> = { key: index };
      for (const [attribute, value] of Object.entries(part.props ?? {})) {
        if (typeof value === "string" && value.startsWith("$")) {
          const binding = value.slice(1);
          if (Object.hasOwn(bindings, binding) && binding.endsWith(`.${attribute}`))
            props[attribute] = bindings[binding];
        } else if (
          ["className", "type", "role", "tabIndex", "aria-hidden", "aria-orientation"].includes(attribute)
        ) {
          props[attribute] = value;
        }
      }
      return createElement(part.tag, props, ...(part.children ?? []).map(render));
    };
    return render(template as Part, 0);
  };
}
