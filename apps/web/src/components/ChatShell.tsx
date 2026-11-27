import type { ComponentProps, CSSProperties } from "react";
import { SidebarProvider } from "./ui/sidebar";
import "../reference-theme.css";

/** Local and remote content use the same shell surfaces and sidebar geometry. */
export function ChatShell(props: ComponentProps<typeof SidebarProvider>) {
  const open = props.controls?.open ?? props.open ?? props.defaultOpen ?? true;
  const className = [
    "h-svh overflow-hidden bg-[var(--app-rail-shell-background)] reference-shell",
    props.className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <SidebarProvider
      {...props}
      className={className}
      style={{ "--app-top-strip-height": "0px" } as CSSProperties}
      data-sidebar-side="left"
      data-sidebar-layout="rail"
      data-shell-sidebar-state={open ? "expanded" : "collapsed"}
    />
  );
}
