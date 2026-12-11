import { routerHook } from "@decky/api";
import { ReactElement } from "react";

// Binds the Y (Options) button on Steam's Downloads page to an action, with a footer hint.
//
// The Downloads route renders a function component that returns a class component element;
// we patch that class's render() to set onOptionsButton/onOptionsActionDescription on its
// root Focusable. Steam already uses Y there for "Change device" when remote Steam clients
// are connected; in that case that action is moved to X (Secondary) so nothing is lost.

const DOWNLOADS_ROUTE = "/library/downloads";

type AnyProps = Record<string, any>;
type RenderFn = (...args: unknown[]) => ReactElement | null;
type ClassComponent = { prototype: { render: RenderFn } };

export interface YButtonAction {
  // Footer hint text, or null to leave the Y button untouched (no hint, no action).
  label: () => string | null;
  onPress: () => void;
}

let action: YButtonAction | null = null;
const patchedClasses = new Map<ClassComponent, RenderFn>();

function decorate(ret: ReactElement | null) {
  const p = ret?.props as AnyProps | undefined;
  if (!p || !action) return;

  const label = action.label();
  if (label === null) return;

  if (p.onOptionsButton && !p.onSecondaryButton) {
    p.onSecondaryButton = p.onOptionsButton;
    p.onSecondaryActionDescription = p.onOptionsActionDescription;
  }
  const onPress = action.onPress;
  p.onOptionsButton = () => onPress();
  p.onOptionsActionDescription = label;
}

function patchPageClass(C: ClassComponent) {
  if (patchedClasses.has(C)) return;
  const orig = C.prototype.render;
  patchedClasses.set(C, orig);
  C.prototype.render = function (this: unknown, ...args: unknown[]) {
    const ret = orig.apply(this, args);
    try {
      decorate(ret);
    } catch (e) {
      console.error("[Download All] failed to decorate Downloads page", e);
    }
    return ret;
  };
}

function routePatch(props: AnyProps) {
  const child = props.children as ReactElement | undefined;
  const origType = child?.type as ((p: AnyProps) => ReactElement) | undefined;
  if (typeof origType !== "function") return props;
  const Wrapped = (p: AnyProps) => {
    const el = origType(p); // decky's wrapper -> createElement(PageFnComponent, p)
    const Fn = el?.type as any;
    if (typeof Fn === "function" && !Fn.prototype?.render) {
      const inner = Fn(el.props) as ReactElement; // -> createElement(PageClass, ...)
      const Cls = inner?.type as any;
      if (Cls?.prototype?.render) {
        patchPageClass(Cls);
        return inner;
      }
    }
    return el; // unknown page structure: leave the page as-is
  };
  props.children = { ...child, type: Wrapped };
  return props;
}

export function patchDownloadsPage(a: YButtonAction): () => void {
  action = a;
  routerHook.addPatch(DOWNLOADS_ROUTE, routePatch);
  return () => {
    routerHook.removePatch(DOWNLOADS_ROUTE, routePatch);
    for (const [C, orig] of patchedClasses) C.prototype.render = orig;
    patchedClasses.clear();
    action = null;
  };
}
