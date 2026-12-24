import {
  Activity,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Database,
  FileEdit,
  FileSpreadsheet,
  FileStack,
  GitCompareArrows,
  GraduationCap,
  Grid3X3,
  HelpCircle,
  Inbox,
  LayoutDashboard,
  MessageSquare,
  Scan,
  ScanText,
  ScrollText,
  Settings,
  Wrench,
} from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { cn } from "@/common/utils";

interface SidebarProps {
  collapsed: boolean;
  onToggle: () => void;
}

export function Sidebar({ collapsed, onToggle }: SidebarProps) {
  const location = useLocation();

  const navItems = [
    { href: "/", label: "Dashboard", icon: LayoutDashboard, testId: "nav-dashboard" },
    { href: "/inbox", label: "Inbox", icon: Inbox, testId: "nav-inbox" },
    { href: "/forms", label: "Form Filler", icon: FileSpreadsheet, testId: "nav-forms" },
    { href: "/depot", label: "Corpus Depot", icon: Database, testId: "nav-depot" },
    { href: "/diff", label: "Compare", icon: GitCompareArrows, testId: "nav-diff" },
    { href: "/pdf-studio", label: "PDF Studio", icon: FileStack, testId: "nav-pdf-studio" },
    { href: "/scan-viewer", label: "Raw Scan", icon: Scan, testId: "nav-scan-viewer" },
    { href: "/book-pipeline", label: "Book Pipeline", icon: BookOpen, testId: "nav-book-pipeline" },
    { href: "/editor", label: "Editor", icon: FileEdit, testId: "nav-editor" },
    { href: "/status", label: "Activity", icon: Activity, testId: "nav-activity" },
    { href: "/chat", label: "Chat", icon: MessageSquare, testId: "nav-chat" },
    { href: "/apps", label: "Apps", icon: Grid3X3, testId: "nav-apps" },
    { href: "/tools", label: "Tools", icon: Wrench, testId: "nav-tools" },
    { href: "/skills", label: "Skills", icon: GraduationCap, testId: "nav-skills" },
    { href: "/logs", label: "Logs", icon: ScrollText, testId: "nav-logs" },
    { href: "/settings", label: "Settings", icon: Settings, testId: "nav-settings" },
    { href: "/ai-settings", label: "AI Settings", icon: Cpu, testId: "nav-ai-settings" },
    { href: "/help", label: "Help", icon: HelpCircle, testId: "nav-help" },
  ];

  return (
    <aside
      className={cn(
        "relative flex flex-col border-r border-slate-800 bg-slate-950/50 backdrop-blur-xl transition-all duration-300 ease-in-out",
        collapsed ? "w-16" : "w-64",
      )}
    >
      <div className="flex h-16 items-center border-b border-slate-800 px-4">
        <div className="flex items-center gap-2 font-semibold text-slate-100">
          <ScanText className="h-6 w-6 text-blue-500" />
          {!collapsed && <span className="animate-in fade-in duration-300">OCR-MCP</span>}
        </div>
      </div>

      <div className="border-b border-slate-800 p-2">
        <button
          onClick={onToggle}
          className="flex w-full items-center justify-center rounded-md p-2 text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
          data-testid="sidebar-toggle"
        >
          {collapsed ? (
            <ChevronRight className="h-5 w-5" />
          ) : (
            <div className="flex items-center w-full">
              <ChevronLeft className="h-5 w-5 mr-3" />
              <span>Collapse</span>
            </div>
          )}
        </button>
      </div>

      <nav className="flex-1 space-y-1 p-2">
        {navItems.map((item) => {
          const isActive = location.pathname === item.href;
          return (
            <Link
              key={item.href}
              to={item.href}
              data-testid={item.testId}
              className={cn(
                "group flex items-center rounded-md px-3 py-2 text-sm font-medium transition-colors hover:bg-slate-800 hover:text-white",
                isActive ? "bg-slate-800 text-white" : "text-slate-300",
                collapsed ? "justify-center" : "justify-start",
              )}
            >
              <item.icon className={cn("h-5 w-5", !collapsed && "mr-3", isActive && "text-blue-400")} />
              {!collapsed && <span>{item.label}</span>}

              {collapsed && (
                <div className="absolute left-full ml-2 hidden rounded bg-slate-800 px-2 py-1 text-xs text-white group-hover:block z-50 whitespace-nowrap">
                  {item.label}
                </div>
              )}
            </Link>
          );
        })}
      </nav>
    </aside>
  );
}
