"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from "firebase/auth";
import { collection, doc, getDoc, getDocs, onSnapshot, serverTimestamp, setDoc, writeBatch } from "firebase/firestore";
import AuthScreen, { type AuthMode } from "@/components/AuthScreen";
import { confirmGoalDeletion, showSuccessToast } from "@/lib/alerts";
import { auth, db, firebaseConfigured } from "@/lib/firebase";

const TASKS_STORAGE_KEY = "gyminhouse.daily-agenda.tasks.v1";
const DAILY_TASKS_STORAGE_KEY = "gyminhouse.daily-agenda.tasks-by-date.v2";
const GOALS_STORAGE_KEY = "gyminhouse.daily-agenda.goals.v1";
const MONTHLY_HISTORY_FILTER_KEY = "gyminhouse.monthly-history.goal-filter.v1";
const LOCAL_DATA_OWNER_KEY = "mytime.firebase-data-owner.v1";
const THEME_STORAGE_KEY = "mytime.theme.v1";
const readTheme = () => {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
};
const subscribeToTheme = (onChange: () => void) => {
  window.addEventListener("mytime-theme-change", onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener("mytime-theme-change", onChange);
    window.removeEventListener("storage", onChange);
  };
};
const localDateKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const minutesFromTime = (time: string) => {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
};
const timeFromMinutes = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const formatMinutes = (minutes: number) => minutes >= 60
  ? `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`
  : `${minutes} min`;
const minutesFromDetail = (detail: string) => Number(detail.match(/(\d+)\s*min/)?.[1] ?? 30);
const localDataOwner = () => {
  try {
    return window.localStorage.getItem(LOCAL_DATA_OWNER_KEY);
  } catch {
    return null;
  }
};
const rememberLocalDataOwner = (uid: string) => {
  try {
    window.localStorage.setItem(LOCAL_DATA_OWNER_KEY, uid);
  } catch {
    // Firebase sigue siendo la fuente de datos si el navegador bloquea el almacenamiento local.
  }
};
const authErrorMessage = (error: unknown) => {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  if (code === "auth/email-already-in-use") return "Ya existe una cuenta con ese correo. Intenta iniciar sesión.";
  if (code === "auth/invalid-email") return "Revisa el formato del correo electrónico.";
  if (code === "auth/weak-password") return "Elige una contraseña más segura, de al menos 6 caracteres.";
  if (code === "auth/invalid-credential" || code === "auth/user-not-found" || code === "auth/wrong-password") return "El correo o la contraseña no coinciden.";
  if (code === "auth/too-many-requests") return "Hubo varios intentos seguidos. Espera un momento y vuelve a probar.";
  if (code === "auth/network-request-failed") return "No hay conexión. Revisa tu internet e inténtalo de nuevo.";
  if (code === "auth/operation-not-allowed") return "Activa el acceso con correo y contraseña en Firebase Console.";
  return "No pudimos completar la solicitud. Inténtalo de nuevo.";
};

type AgendaTask = {
  id: number;
  time: string;
  end: string;
  title: string;
  note: string;
  icon: string;
  color: string;
  done: boolean;
  goalName?: string;
  goalNames?: string[];
  completedGoalNames?: string[];
  actualMinutes?: number;
  actualMinutesByGoal?: Record<string, number>;
};

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};

type Goal = {
  name: string;
  detail: string;
  dailyMinutes: number;
  value: number;
  total: number;
  color: string;
  completedDates: string[];
  completedMinutes: Record<string, number>;
  compatibleGoalNames: string[];
};

type PlannerDateProposal = {
  tasks: AgendaTask[];
  noFit: string[];
  unavailable: string[];
};

type PlannerRescheduleItem = {
  goalName: string;
  dateKey: string;
  task?: AgendaTask;
  issue?: "noFit" | "unavailable";
};

const isStoredAgendaTask = (task: unknown): task is AgendaTask => {
  if (!task || typeof task !== "object") return false;
  const candidate = task as Partial<AgendaTask>;
  return typeof candidate.id === "number" && typeof candidate.time === "string" &&
    typeof candidate.end === "string" && typeof candidate.title === "string" &&
    typeof candidate.note === "string" && typeof candidate.done === "boolean";
};

const taskGoalNames = (task: AgendaTask) => task.goalNames?.length
  ? task.goalNames
  : task.goalName ? [task.goalName] : [];

const taskGoalIsCompleted = (task: AgendaTask, goalName: string) => task.completedGoalNames
  ? task.completedGoalNames.includes(goalName)
  : task.done;

const combinedTimeOverlap = (tasks: AgendaTask[]) => tasks.reduce((total, task) => {
  const names = taskGoalNames(task);
  if (names.length < 2) return total;
  const minutesByGoal = names.map((name) => taskGoalIsCompleted(task, name) ? task.actualMinutesByGoal?.[name] ?? 0 : 0);
  return total + Math.max(0, minutesByGoal.reduce((sum, minutes) => sum + minutes, 0) - Math.max(0, ...minutesByGoal));
}, 0);

const normalizeTasksByDate = (value: unknown): Record<string, AgendaTask[]> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const validEntries = Object.entries(value).filter(([, tasks]) =>
    Array.isArray(tasks) && tasks.every(isStoredAgendaTask)
  ) as [string, AgendaTask[]][];
  return Object.fromEntries(validEntries.map(([date, tasks]) => [date, tasks.map((task) => {
    const goalNames = taskGoalNames(task).filter((name) => typeof name === "string" && name);
    const completedGoalNames = Array.isArray(task.completedGoalNames)
      ? task.completedGoalNames.filter((name) => goalNames.includes(name))
      : task.done ? goalNames : [];
    const actualMinutes = typeof task.actualMinutes === "number" ? task.actualMinutes : 0;
    const actualMinutesByGoal = task.actualMinutesByGoal && typeof task.actualMinutesByGoal === "object" && !Array.isArray(task.actualMinutesByGoal)
      ? Object.fromEntries(Object.entries(task.actualMinutesByGoal).filter(([name, minutes]) => goalNames.includes(name) && typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0))
      : completedGoalNames.length ? Object.fromEntries(completedGoalNames.map((name) => [name, actualMinutes])) : {};
    return {
      ...task,
      goalName: typeof task.goalName === "string" ? task.goalName : goalNames[0] ?? "",
      goalNames,
      completedGoalNames,
      actualMinutes,
      actualMinutesByGoal,
    };
  })]));
};

const normalizeGoals = (value: unknown): Goal[] | null => {
  if (!Array.isArray(value) || !value.every((goal) =>
    goal && typeof goal.name === "string" && typeof goal.detail === "string" &&
    typeof goal.value === "number" && typeof goal.total === "number" && typeof goal.color === "string"
  )) return null;

  const validNames = new Set(value.map((goal) => goal.name));
  return value.map((goal) => ({
    ...goal,
    dailyMinutes: typeof goal.dailyMinutes === "number" ? goal.dailyMinutes : minutesFromDetail(goal.detail),
    compatibleGoalNames: Array.isArray(goal.compatibleGoalNames)
      ? [...new Set(goal.compatibleGoalNames.filter((name: unknown) => typeof name === "string" && name !== goal.name && validNames.has(name)))]
      : [],
    completedDates: Array.isArray(goal.completedDates) ? goal.completedDates.filter((date: unknown) => typeof date === "string") : [],
    completedMinutes: goal.completedMinutes && typeof goal.completedMinutes === "object" && !Array.isArray(goal.completedMinutes)
      ? Object.fromEntries(Object.entries(goal.completedMinutes).filter(([date, minutes]) =>
        /^\d{4}-\d{2}-\d{2}$/.test(date) && typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0
      ))
      : {},
  }));
};

const initialTasks: AgendaTask[] = [
  { id: 1, time: "06:30", end: "07:15", title: "Movimiento y fuerza", note: "Entrenamiento · 45 min", icon: "↗", color: "lime", done: true },
  { id: 2, time: "07:15", end: "07:45", title: "Escuchar charla", note: "Mientras entrenas · 30 min", icon: "♫", color: "violet", done: true },
  { id: 3, time: "08:00", end: "08:40", title: "Inglés", note: "Lección + vocabulario · 40 min", icon: "文", color: "blue", done: false },
  { id: 4, time: "09:00", end: "09:30", title: "Lectura", note: "Un capítulo · 30 min", icon: "▤", color: "peach", done: false },
  { id: 5, time: "10:00", end: "10:30", title: "Estudio de la Biblia", note: "Lectura y reflexión · 30 min", icon: "✧", color: "yellow", done: false },
  { id: 6, time: "13:00", end: "14:30", title: "Proyecto personal", note: "Avanzar en MyTime · 1 h 30 min", icon: "⌘", color: "pink", done: false },
];

const initialGoals = [
  { name: "Ejercicio", detail: "4 días esta semana", dailyMinutes: 45, value: 0, total: 4, color: "lime", completedDates: [] as string[], completedMinutes: {} as Record<string, number>, compatibleGoalNames: [] as string[] },
  { name: "Estudiar inglés", detail: "Meta de hoy · 40 min", dailyMinutes: 40, value: 0, total: 1, color: "blue", completedDates: [] as string[], completedMinutes: {} as Record<string, number>, compatibleGoalNames: [] as string[] },
  { name: "Leer", detail: "Meta de hoy · 30 min", dailyMinutes: 30, value: 0, total: 1, color: "peach", completedDates: [] as string[], completedMinutes: {} as Record<string, number>, compatibleGoalNames: [] as string[] },
  { name: "Estudio bíblico", detail: "Meta de hoy · 30 min", dailyMinutes: 30, value: 0, total: 1, color: "yellow", completedDates: [] as string[], completedMinutes: {} as Record<string, number>, compatibleGoalNames: [] as string[] },
];

export default function Home() {
  const [activeView, setActiveView] = useState<"agenda" | "weekly" | "monthly" | "annual" | "objectives">("agenda");
  const [showMobileMenu, setShowMobileMenu] = useState(false);
  const theme = useSyncExternalStore(subscribeToTheme, readTheme, () => "light");
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [installHelp, setInstallHelp] = useState<"ios" | "android" | "installed" | null>(null);
  const agendaDatePickerRef = useRef<HTMLInputElement>(null);
  const [tasksByDate, setTasksByDate] = useState<Record<string, AgendaTask[]>>({});
  const [tasksLoaded, setTasksLoaded] = useState(false);
  const [goals, setGoals] = useState<Goal[]>(initialGoals);
  const [goalsLoaded, setGoalsLoaded] = useState(false);
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authLoaded, setAuthLoaded] = useState(!firebaseConfigured);
  const [cloudLoaded, setCloudLoaded] = useState(!firebaseConfigured);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [cloudError, setCloudError] = useState("");
  const [cloudSaving, setCloudSaving] = useState(false);
  const [cloudRetry, setCloudRetry] = useState(0);
  const localStateRef = useRef({ goals, tasksByDate });
  const syncedStateRef = useRef({ goals, tasksByDate });
  const plannerTaskIdRef = useRef(0);
  const [todayKey, setTodayKey] = useState("2000-01-01");
  const [todayLabel, setTodayLabel] = useState("");
  const [agendaDateKey, setAgendaDateKey] = useState("2000-01-01");
  const [monthOffset, setMonthOffset] = useState(0);
  const [yearOffset, setYearOffset] = useState(0);
  const [selectedMonthDate, setSelectedMonthDate] = useState<string | null>(null);
  const [showMonthlyHistory, setShowMonthlyHistory] = useState(false);
  const [historyGoalFilter, setHistoryGoalFilter] = useState("");
  const [historyFilterLoaded, setHistoryFilterLoaded] = useState(false);
  const [completionEntry, setCompletionEntry] = useState<{ goalName: string; dateKey: string; taskId?: number } | null>(null);
  const [completionMinutes, setCompletionMinutes] = useState("30");
  const [completionError, setCompletionError] = useState("");
  const visibleMonth = new Date(`${todayKey}T12:00:00`);
  visibleMonth.setDate(1);
  visibleMonth.setMonth(visibleMonth.getMonth() + monthOffset);
  const monthStartOffset = (visibleMonth.getDay() + 6) % 7;
  const monthDaysCount = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + 1, 0).getDate();
  const monthCells = Array.from({ length: Math.ceil((monthStartOffset + monthDaysCount) / 7) * 7 }, (_, index) => {
    const day = index - monthStartOffset + 1;
    return day > 0 && day <= monthDaysCount ? new Date(visibleMonth.getFullYear(), visibleMonth.getMonth(), day, 12) : null;
  });
  const monthTitle = new Intl.DateTimeFormat("es", { month: "long", year: "numeric" }).format(visibleMonth);
  const monthPrefix = `${visibleMonth.getFullYear()}-${String(visibleMonth.getMonth() + 1).padStart(2, "0")}-`;
  const monthlyHistory = Array.from(new Set(goals.flatMap((goal) => goal.completedDates.filter((date) => date.startsWith(monthPrefix)))))
    .sort((a, b) => b.localeCompare(a));
  const monthlyGoalCompletions = goals.flatMap((goal) => goal.completedDates.filter((date) => date.startsWith(monthPrefix)));
  const monthlyGoalMinutes = goals.reduce((sum, goal) => sum + Object.entries(goal.completedMinutes).reduce((goalSum, [date, minutes]) => goalSum + (date.startsWith(monthPrefix) ? minutes : 0), 0), 0);
  const monthlySharedTimeOverlap = Object.entries(tasksByDate).reduce((sum, [date, dayTasks]) => sum + (date.startsWith(monthPrefix) ? combinedTimeOverlap(dayTasks) : 0), 0);
  const monthlyDedicatedMinutes = Math.max(0, monthlyGoalMinutes - monthlySharedTimeOverlap);
  const monthlyUnloggedCount = goals.reduce((count, goal) => count + goal.completedDates.filter((date) => date.startsWith(monthPrefix) && goal.completedMinutes[date] === undefined).length, 0);
  const monthlyGoalTime = goals.map((goal) => ({
    name: goal.name,
    color: goal.color,
    minutes: Object.entries(goal.completedMinutes).reduce((sum, [date, minutes]) => sum + (date.startsWith(monthPrefix) ? minutes : 0), 0),
  }));
  const monthlyGoalTimeMax = Math.max(1, ...monthlyGoalTime.map((goal) => goal.minutes));
  const activeHistoryGoalFilter = goals.some((goal) => goal.name === historyGoalFilter) ? historyGoalFilter : "";
  const filteredMonthlyHistory = monthlyHistory.filter((dateKey) =>
    !activeHistoryGoalFilter || goals.some((goal) => goal.name === activeHistoryGoalFilter && goal.completedDates.includes(dateKey))
  );
  const currentDate = new Date(`${todayKey}T12:00:00`);
  const mondayOffset = (currentDate.getDay() + 6) % 7;
  const weekDates = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(currentDate);
    date.setDate(currentDate.getDate() - mondayOffset + index);
    return date;
  });
  const weeklyDays = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
  const weeklyCompletionCount = goals.reduce((sum, goal) => sum + goal.completedDates.filter((date) => weekDates.some((day) => localDateKey(day) === date)).length, 0);
  const weeklyCompletedDays = weekDates.filter((day) => goals.some((goal) => goal.completedDates.includes(localDateKey(day)))).length;
  const weeklyGoalProgress = (goal: Goal) => goal.completedDates.filter((date) => weekDates.some((day) => localDateKey(day) === date)).length;
  const weeklyGoalMinutes = goals.reduce((sum, goal) => sum + weekDates.reduce((weekSum, day) => weekSum + (goal.completedMinutes[localDateKey(day)] ?? 0), 0), 0);
  const weeklySharedTimeOverlap = weekDates.reduce((sum, day) => sum + combinedTimeOverlap(tasksByDate[localDateKey(day)] ?? []), 0);
  const weeklyDedicatedMinutes = Math.max(0, weeklyGoalMinutes - weeklySharedTimeOverlap);
  const weeklyGoalTime = goals.map((goal) => ({
    name: goal.name,
    color: goal.color,
    minutes: weekDates.reduce((sum, day) => sum + (goal.completedMinutes[localDateKey(day)] ?? 0), 0),
  }));
  const weeklyGoalTimeMax = Math.max(1, ...weeklyGoalTime.map((goal) => goal.minutes));
  const annualYear = Number(todayKey.slice(0, 4)) + yearOffset;
  const annualPrefix = `${annualYear}-`;
  const annualGoalTime = goals.map((goal) => ({
    name: goal.name,
    color: goal.color,
    minutes: Object.entries(goal.completedMinutes).reduce((sum, [date, minutes]) => sum + (date.startsWith(annualPrefix) ? minutes : 0), 0),
  }));
  const annualGoalMinutes = annualGoalTime.reduce((sum, goal) => sum + goal.minutes, 0);
  const annualSharedTimeOverlap = Object.entries(tasksByDate).reduce((sum, [date, dayTasks]) => sum + (date.startsWith(annualPrefix) ? combinedTimeOverlap(dayTasks) : 0), 0);
  const annualDedicatedMinutes = Math.max(0, annualGoalMinutes - annualSharedTimeOverlap);
  const annualGoalTimeMax = Math.max(1, ...annualGoalTime.map((goal) => goal.minutes));
  const [showGoalForm, setShowGoalForm] = useState(false);
  const [editingGoalName, setEditingGoalName] = useState<string | null>(null);
  const [goalFormError, setGoalFormError] = useState("");
  const [goalName, setGoalName] = useState("");
  const [goalMinutes, setGoalMinutes] = useState("30");
  const [goalDays, setGoalDays] = useState("1");
  const [goalCompatibleNames, setGoalCompatibleNames] = useState<string[]>([]);
  const [showActivityForm, setShowActivityForm] = useState(false);
  const [activityTitle, setActivityTitle] = useState("");
  const [activityTime, setActivityTime] = useState("15:00");
  const [activityDuration, setActivityDuration] = useState("30");
  const [activityGoalName, setActivityGoalName] = useState("");
  const [formError, setFormError] = useState("");
  const [showPlanner, setShowPlanner] = useState(false);
  const [plannerStart, setPlannerStart] = useState("08:00");
  const [plannerEnd, setPlannerEnd] = useState("21:00");
  const [plannerProposal, setPlannerProposal] = useState<AgendaTask[] | null>(null);
  const [plannerUnscheduled, setPlannerUnscheduled] = useState<string[]>([]);
  const [plannerDestinationDates, setPlannerDestinationDates] = useState<Record<string, string>>({});
  const [plannerRescheduleProposal, setPlannerRescheduleProposal] = useState<PlannerRescheduleItem[] | null>(null);
  const [plannerError, setPlannerError] = useState("");

  useEffect(() => {
    localStateRef.current = { goals, tasksByDate };
  }, [goals, tasksByDate]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    const captureInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };
    const clearInstallPrompt = () => setInstallPrompt(null);
    window.addEventListener("beforeinstallprompt", captureInstallPrompt);
    window.addEventListener("appinstalled", clearInstallPrompt);
    return () => {
      window.removeEventListener("beforeinstallprompt", captureInstallPrompt);
      window.removeEventListener("appinstalled", clearInstallPrompt);
    };
  }, []);

  useEffect(() => {
    if (!installHelp) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setInstallHelp(null);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [installHelp]);

  const toggleTheme = () => {
    const nextTheme = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = nextTheme;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
    } catch {
      // The theme still applies for this session when storage is unavailable.
    }
    window.dispatchEvent(new Event("mytime-theme-change"));
  };

  const installMyTime = async () => {
    document.querySelector<HTMLDetailsElement>(".account-menu")?.removeAttribute("open");
    const isStandalone = window.matchMedia("(display-mode: standalone)").matches ||
      ("standalone" in navigator && Boolean((navigator as Navigator & { standalone?: boolean }).standalone));
    if (isStandalone) {
      setInstallHelp("installed");
      return;
    }

    if (installPrompt) {
      try {
        await installPrompt.prompt();
        const choice = await installPrompt.userChoice;
        if (choice.outcome === "accepted") setInstallPrompt(null);
      } catch {
        setInstallPrompt(null);
        setInstallHelp("android");
      }
      return;
    }

    const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    setInstallHelp(isIos ? "ios" : "android");
  };

  useEffect(() => {
    if (!showMobileMenu) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShowMobileMenu(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [showMobileMenu]);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      const today = new Date();
      setTodayKey(localDateKey(today));
      setAgendaDateKey(localDateKey(today));
      setTodayLabel(new Intl.DateTimeFormat("es", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      }).format(today).toLocaleUpperCase("es"));
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, []);

  useEffect(() => {
    if (!firebaseConfigured || !auth) return;

    return onAuthStateChanged(auth, (user) => {
      setAuthUser(user);
      setCloudLoaded(!user);
      setAuthError("");
      setCloudError("");
      setAuthLoaded(true);
    }, () => {
      setAuthUser(null);
      setAuthError("No pudimos comprobar tu sesión. Vuelve a intentarlo.");
      setAuthLoaded(true);
    });
  }, []);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      try {
        const today = localDateKey(new Date());
        const datedTasks = window.localStorage.getItem(DAILY_TASKS_STORAGE_KEY);
        const legacyTasks = window.localStorage.getItem(TASKS_STORAGE_KEY);
        if (datedTasks) {
          const parsedByDate: unknown = JSON.parse(datedTasks);
          if (parsedByDate && typeof parsedByDate === "object" && !Array.isArray(parsedByDate)) {
            setTasksByDate(normalizeTasksByDate(parsedByDate));
          }
        } else if (legacyTasks) {
          const parsedTasks: unknown = JSON.parse(legacyTasks);
          if (Array.isArray(parsedTasks) && parsedTasks.every(isStoredAgendaTask)) {
            setTasksByDate(normalizeTasksByDate({ [today]: parsedTasks }));
          } else {
            setTasksByDate({ [today]: initialTasks });
          }
        } else {
          setTasksByDate({ [today]: initialTasks });
        }
      } catch {
        // Si los datos locales están dañados o el navegador los bloquea, se usa la agenda de ejemplo.
      } finally {
        setTasksLoaded(true);
      }
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, []);

  useEffect(() => {
    if (!tasksLoaded || (authUser && !cloudLoaded)) return;
    try {
      window.localStorage.setItem(DAILY_TASKS_STORAGE_KEY, JSON.stringify(tasksByDate));
    } catch {
      // La agenda sigue disponible durante esta sesión si el navegador no permite guardar.
    }
  }, [tasksByDate, tasksLoaded, authUser, cloudLoaded]);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      try {
        const savedGoals = window.localStorage.getItem(GOALS_STORAGE_KEY);
        if (savedGoals) {
          const parsedGoals: unknown = JSON.parse(savedGoals);
          if (Array.isArray(parsedGoals) && parsedGoals.every((goal) =>
            typeof goal.name === "string" && typeof goal.detail === "string" &&
            typeof goal.value === "number" && typeof goal.total === "number" &&
            typeof goal.color === "string"
          )) {
            const normalizedGoals = normalizeGoals(parsedGoals);
            if (normalizedGoals) setGoals(normalizedGoals);
          }
        }
      } catch {
        // Si los datos locales están dañados o el navegador bloquea el almacenamiento, se usan objetivos de ejemplo.
      } finally {
        setGoalsLoaded(true);
      }
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, []);

  useEffect(() => {
    if (!authLoaded || !tasksLoaded || !goalsLoaded) return;
    if (!authUser || !db) return;
    const cloudDb = db;

    let cancelled = false;
    let stopGoalsListening: (() => void) | undefined;
    let stopAgendaListening: (() => void) | undefined;
    const userPath = `users/${authUser.uid}`;
    const userRef = doc(cloudDb, "users", authUser.uid);
    const metadataRef = doc(cloudDb, userPath, "appState", "metadata");
    const goalsRef = doc(cloudDb, userPath, "appState", "goals");
    const agendaRef = collection(cloudDb, userPath, "agenda");

    const updateLoadedState = (nextGoals: Goal[], nextTasks: Record<string, AgendaTask[]>) => {
      localStateRef.current = { goals: nextGoals, tasksByDate: nextTasks };
      syncedStateRef.current = { goals: nextGoals, tasksByDate: nextTasks };
      setGoals(nextGoals);
      setTasksByDate(nextTasks);
      rememberLocalDataOwner(authUser.uid);
    };

    const loadCloudState = async () => {
      try {
        const [userSnapshot, metadataSnapshot, goalsSnapshot, agendaSnapshot] = await Promise.all([
          getDoc(userRef),
          getDoc(metadataRef),
          getDoc(goalsRef),
          getDocs(agendaRef),
        ]);
        if (cancelled) return;

        await setDoc(userRef, {
          uid: authUser.uid,
          ...(userSnapshot.exists() ? {} : { createdAt: serverTimestamp() }),
          updatedAt: serverTimestamp(),
        }, { merge: true });

        if (metadataSnapshot.exists()) {
          if (!goalsSnapshot.exists()) throw new Error("Missing Firebase goals document");
          const remoteGoals = normalizeGoals(goalsSnapshot.data().goals);
          if (!remoteGoals) throw new Error("Invalid Firebase goals document");
          const remoteTasks = normalizeTasksByDate(Object.fromEntries(agendaSnapshot.docs.map((item) => [item.id, item.data().tasks])));
          updateLoadedState(remoteGoals, remoteTasks);
        } else {
          const previousOwner = localDataOwner();
          const canImportLocalData = !previousOwner || previousOwner === authUser.uid;
          const nextTasks = canImportLocalData ? localStateRef.current.tasksByDate : { [localDateKey(new Date())]: initialTasks };
          const nextGoals = canImportLocalData ? localStateRef.current.goals : initialGoals;
          await setDoc(goalsRef, { goals: JSON.parse(JSON.stringify(nextGoals)), updatedAt: serverTimestamp() });
          const entries = Object.entries(nextTasks);
          for (let start = 0; start < entries.length; start += 400) {
            const batch = writeBatch(cloudDb);
            for (const [date, tasks] of entries.slice(start, start + 400)) {
              batch.set(doc(agendaRef, date), { tasks: JSON.parse(JSON.stringify(tasks)), updatedAt: serverTimestamp() });
            }
            await batch.commit();
          }
          await setDoc(metadataRef, { initialized: true, updatedAt: serverTimestamp() });
          if (cancelled) return;
          updateLoadedState(nextGoals, nextTasks);
        }

        stopGoalsListening = onSnapshot(goalsRef, (remoteSnapshot) => {
          if (cancelled || !remoteSnapshot.exists() || remoteSnapshot.metadata.hasPendingWrites) return;
          const remoteGoals = normalizeGoals(remoteSnapshot.data().goals);
          if (!remoteGoals) return;
          syncedStateRef.current = { ...syncedStateRef.current, goals: remoteGoals };
          if (JSON.stringify(remoteGoals) !== JSON.stringify(localStateRef.current.goals)) {
            localStateRef.current = { ...localStateRef.current, goals: remoteGoals };
            setGoals(remoteGoals);
          }
        }, () => setCloudError("No pudimos sincronizar tus objetivos. Comprueba tu conexión e inténtalo de nuevo."));
        stopAgendaListening = onSnapshot(agendaRef, (remoteSnapshot) => {
          if (cancelled || remoteSnapshot.metadata.hasPendingWrites) return;
          const remoteTasks = normalizeTasksByDate(Object.fromEntries(remoteSnapshot.docs.map((item) => [item.id, item.data().tasks])));
          syncedStateRef.current = { ...syncedStateRef.current, tasksByDate: remoteTasks };
          if (JSON.stringify(remoteTasks) !== JSON.stringify(localStateRef.current.tasksByDate)) {
            localStateRef.current = { ...localStateRef.current, tasksByDate: remoteTasks };
            setTasksByDate(remoteTasks);
          }
        }, () => setCloudError("No pudimos sincronizar tu agenda. Comprueba tu conexión e inténtalo de nuevo."));
        setCloudLoaded(true);
      } catch {
        if (!cancelled) setCloudError("No pudimos abrir tus datos en Firebase. Revisa la configuración y las reglas de Firestore.");
      }
    };

    void loadCloudState();
    return () => {
      cancelled = true;
      stopGoalsListening?.();
      stopAgendaListening?.();
    };
  }, [authLoaded, authUser, tasksLoaded, goalsLoaded, cloudRetry]);

  useEffect(() => {
    if (!tasksLoaded || !goalsLoaded || (authUser && !cloudLoaded)) return;
    try {
      window.localStorage.setItem(GOALS_STORAGE_KEY, JSON.stringify(goals));
    } catch {
      // Los objetivos siguen disponibles durante esta sesión si no se pueden guardar localmente.
    }
  }, [goals, goalsLoaded, authUser, cloudLoaded, tasksLoaded]);

  useEffect(() => {
    if (!authUser || !db || !cloudLoaded) return;
    const cloudDb = db;
    const timeoutId = window.setTimeout(() => {
      const previous = syncedStateRef.current;
      const current = {
        goals: JSON.parse(JSON.stringify(goals)) as Goal[],
        tasksByDate: JSON.parse(JSON.stringify(tasksByDate)) as Record<string, AgendaTask[]>,
      };
      const goalsChanged = JSON.stringify(previous.goals) !== JSON.stringify(current.goals);
      const dateKeys = new Set([...Object.keys(previous.tasksByDate), ...Object.keys(current.tasksByDate)]);
      const changedDates = [...dateKeys].filter((date) =>
        JSON.stringify(previous.tasksByDate[date] ?? null) !== JSON.stringify(current.tasksByDate[date] ?? null)
      );
      if (!goalsChanged && changedDates.length === 0) return;

      const userPath = `users/${authUser.uid}`;
      const batch = writeBatch(cloudDb);
      if (goalsChanged) batch.set(doc(cloudDb, userPath, "appState", "goals"), { goals: current.goals, updatedAt: serverTimestamp() });
      for (const date of changedDates) {
        const dayRef = doc(cloudDb, userPath, "agenda", date);
        if (current.tasksByDate[date]) batch.set(dayRef, { tasks: current.tasksByDate[date], updatedAt: serverTimestamp() });
        else batch.delete(dayRef);
      }
      setCloudSaving(true);
      void batch.commit()
        .then(() => {
          syncedStateRef.current = current;
          setCloudError("");
        })
        .catch(() => setCloudError("No pudimos guardar tus cambios en Firebase. Comprueba tu conexión e inténtalo de nuevo."))
        .finally(() => setCloudSaving(false));
    }, 500);
    return () => window.clearTimeout(timeoutId);
  }, [authUser, cloudLoaded, goals, tasksByDate]);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      try {
        const savedFilter = window.localStorage.getItem(MONTHLY_HISTORY_FILTER_KEY);
        if (savedFilter) setHistoryGoalFilter(savedFilter);
      } catch {
        // El filtro sigue siendo usable aunque el navegador bloquee el almacenamiento local.
      } finally {
        setHistoryFilterLoaded(true);
      }
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, []);

  useEffect(() => {
    if (!historyFilterLoaded || !goalsLoaded) return;
    try {
      window.localStorage.setItem(MONTHLY_HISTORY_FILTER_KEY, activeHistoryGoalFilter);
    } catch {
      // La selección del filtro sigue activa durante la sesión si no se puede guardar.
    }
  }, [activeHistoryGoalFilter, goalsLoaded, historyFilterLoaded]);

  const tasks = tasksByDate[agendaDateKey] ?? [];
  const completed = tasks.filter((task) => task.done).length;
  const progressPercent = tasks.length ? Math.round(completed / tasks.length * 100) : 0;
  const agendaDate = new Date(`${agendaDateKey}T12:00:00`);
  const agendaDateLabel = new Intl.DateTimeFormat("es", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(agendaDate).toLocaleUpperCase("es");
  const plannerMinimumDateObject = new Date(`${agendaDateKey}T12:00:00`);
  plannerMinimumDateObject.setDate(plannerMinimumDateObject.getDate() + 1);
  const plannerMinimumDate = localDateKey(plannerMinimumDateObject);
  const plannerRescheduleTasks = new Map((plannerRescheduleProposal ?? []).flatMap((item) => item.task ? [[item.task.id, item.task] as const] : []));
  const plannerPlannedCount = (plannerProposal?.length ?? 0) + plannerRescheduleTasks.size;
  const completionTask = completionEntry?.taskId
    ? (tasksByDate[completionEntry.dateKey] ?? []).find((task) => task.id === completionEntry.taskId)
    : undefined;
  const canMarkCompletionPending = completionEntry
    ? completionTask
      ? taskGoalIsCompleted(completionTask, completionEntry.goalName)
      : goals.find((goal) => goal.name === completionEntry.goalName)?.completedDates.includes(completionEntry.dateKey) ?? false
    : false;
  const moveAgendaDate = (days: number) => {
    const nextDate = new Date(`${agendaDateKey}T12:00:00`);
    nextDate.setDate(nextDate.getDate() + days);
    setAgendaDateKey(localDateKey(nextDate));
  };
  const openAgendaDatePicker = () => {
    const picker = agendaDatePickerRef.current;
    if (!picker) return;
    if (typeof picker.showPicker === "function") picker.showPicker();
    else {
      picker.focus();
      picker.click();
    }
  };
  const openPlanner = () => {
    const nextDay = new Date(`${agendaDateKey}T12:00:00`);
    nextDay.setDate(nextDay.getDate() + 1);
    setPlannerProposal(null);
    setPlannerUnscheduled([]);
    setPlannerDestinationDates({});
    setPlannerRescheduleProposal(null);
    setPlannerError("");
    setShowPlanner(true);
  };
  const proposeGoalsForDate = (goalsToPlan: Goal[], dateKey: string, additionalTasks: AgendaTask[] = []): PlannerDateProposal => {
    const windowStart = minutesFromTime(plannerStart);
    const windowEnd = minutesFromTime(plannerEnd);
    const targetDate = new Date(`${dateKey}T12:00:00`);
    if (Number.isNaN(targetDate.getTime()) || windowEnd <= windowStart) {
      return { tasks: [], noFit: [], unavailable: goalsToPlan.map((goal) => goal.name) };
    }
    const monday = new Date(targetDate);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const sunday = new Date(monday);
    sunday.setDate(sunday.getDate() + 6);
    const weekStart = localDateKey(monday);
    const weekEnd = localDateKey(sunday);
    const existingTasks = tasksByDate[dateKey] ?? [];
    const eligibleGoals: Goal[] = [];
    const unavailable: string[] = [];
    for (const goal of goalsToPlan) {
      const weeklyCount = goal.completedDates.filter((date) => date >= weekStart && date <= weekEnd).length;
      const weeklyScheduledCount = Object.entries(tasksByDate).reduce((count, [date, tasks]) => {
        if (date < weekStart || date > weekEnd) return count;
        return count + tasks.filter((task) => taskGoalNames(task).includes(goal.name) && !taskGoalIsCompleted(task, goal.name)).length;
      }, 0);
      const alreadyScheduled = existingTasks.some((task) => taskGoalNames(task).includes(goal.name));
      if (goal.completedDates.includes(dateKey) || weeklyCount + weeklyScheduledCount >= goal.total || alreadyScheduled) unavailable.push(goal.name);
      else eligibleGoals.push(goal);
    }
    const occupied = [...existingTasks, ...additionalTasks].map((task) => ({ start: minutesFromTime(task.time), end: minutesFromTime(task.end) }));
    const tasks: AgendaTask[] = [];
    const noFit: string[] = [];
    const usedIds = Object.values(tasksByDate).flat().reduce((max, task) => Math.max(max, task.id + 1), Date.now());
    let nextId = Math.max(plannerTaskIdRef.current, Date.now(), usedIds);

    const validGoals = eligibleGoals.filter((goal) => {
      const valid = Number.isInteger(goal.dailyMinutes) && goal.dailyMinutes >= 1 && goal.dailyMinutes <= 1440;
      if (!valid) noFit.push(goal.name);
      return valid;
    });
    const groupedGoals: Goal[][] = [];
    const groupedNames = new Set<string>();
    for (const goal of validGoals) {
      if (groupedNames.has(goal.name)) continue;
      const group = [goal];
      groupedNames.add(goal.name);
      for (const candidate of validGoals) {
        if (groupedNames.has(candidate.name)) continue;
        const compatibleWithGroup = group.every((member) =>
          member.compatibleGoalNames.includes(candidate.name) && candidate.compatibleGoalNames.includes(member.name)
        );
        if (compatibleWithGroup) {
          group.push(candidate);
          groupedNames.add(candidate.name);
        }
      }
      groupedGoals.push(group);
    }

    for (const group of groupedGoals) {
      const duration = Math.max(...group.map((goal) => goal.dailyMinutes));

      let start = windowStart;
      let slot: { start: number; end: number } | undefined;
      while (start + duration <= windowEnd) {
        const conflict = occupied.find((range) => start < range.end && start + duration > range.start);
        if (!conflict) {
          slot = { start, end: start + duration };
          break;
        }
        start = Math.max(start + 1, conflict.end);
      }

      if (!slot) {
        noFit.push(...group.map((goal) => goal.name));
        continue;
      }

      occupied.push(slot);
      const goalNames = group.map((goal) => goal.name);
      const firstGoal = group[0];
      const icon = group.length > 1 ? "✦" : firstGoal.color === "lime" ? "↗" : firstGoal.color === "blue" ? "文" : firstGoal.color === "peach" ? "▤" : firstGoal.color === "yellow" ? "✧" : "✦";
      tasks.push({
        id: nextId++,
        time: timeFromMinutes(slot.start),
        end: timeFromMinutes(slot.end),
        title: goalNames.join(" + "),
        note: group.length > 1
          ? `Objetivos combinados · ${group.map((goal) => `${goal.name} ${goal.dailyMinutes} min`).join(" + ")}`
          : `Objetivo personal · ${duration} min`,
        icon,
        color: firstGoal.color,
        done: false,
        goalName: firstGoal.name,
        goalNames,
        completedGoalNames: [],
        actualMinutes: 0,
        actualMinutesByGoal: {},
      });
    }

    plannerTaskIdRef.current = nextId;
    return { tasks: tasks.sort((first, second) => first.time.localeCompare(second.time)), noFit, unavailable };
  };
  const validatePlannerWindow = () => {
    const start = minutesFromTime(plannerStart);
    const end = minutesFromTime(plannerEnd);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) return true;
    setPlannerError("Indica un horario válido y asegúrate de que la hora de fin sea posterior a la de inicio.");
    return false;
  };
  const generatePlannerProposal = () => {
    if (!validatePlannerWindow()) {
      setPlannerProposal(null);
      setPlannerRescheduleProposal(null);
      return;
    }
    const result = proposeGoalsForDate(goals, agendaDateKey);
    setPlannerError("");
    setPlannerProposal(result.tasks);
    setPlannerUnscheduled(result.noFit);
    const nextDay = new Date(`${agendaDateKey}T12:00:00`);
    nextDay.setDate(nextDay.getDate() + 1);
    const defaultDate = localDateKey(nextDay);
    setPlannerDestinationDates(Object.fromEntries(result.noFit.map((name) => [name, defaultDate])));
    setPlannerRescheduleProposal(null);
  };
  const generateRescheduleProposal = () => {
    if (!validatePlannerWindow()) {
      setPlannerRescheduleProposal(null);
      return;
    }
    const goalsToReschedule = goals.filter((goal) => plannerUnscheduled.includes(goal.name));
    const invalidDate = goalsToReschedule.find((goal) => !plannerDestinationDates[goal.name] || plannerDestinationDates[goal.name] <= agendaDateKey);
    if (invalidDate) {
      setPlannerError(`Elige una fecha posterior al día que estás planificando para “${invalidDate.name}”.`);
      setPlannerRescheduleProposal(null);
      return;
    }
    const goalsByDate = new Map<string, Goal[]>();
    for (const goal of goalsToReschedule) {
      const dateKey = plannerDestinationDates[goal.name];
      goalsByDate.set(dateKey, [...(goalsByDate.get(dateKey) ?? []), goal]);
    }
    const proposal: PlannerRescheduleItem[] = [];
    for (const [dateKey, dateGoals] of goalsByDate) {
      const result = proposeGoalsForDate(dateGoals, dateKey);
      for (const goal of dateGoals) {
        const task = result.tasks.find((candidate) => taskGoalNames(candidate).includes(goal.name));
        if (task) proposal.push({ goalName: goal.name, dateKey, task });
        else if (result.unavailable.includes(goal.name)) proposal.push({ goalName: goal.name, dateKey, issue: "unavailable" });
        else proposal.push({ goalName: goal.name, dateKey, issue: "noFit" });
      }
    }
    setPlannerError("");
    setPlannerRescheduleProposal(proposal);
  };
  const applyPlannerProposal = () => {
    if (!plannerProposal?.length && !plannerRescheduleProposal?.some((item) => item.task)) return;
    setTasksByDate((current) => {
      const next = { ...current };
      if (plannerProposal?.length) {
        next[agendaDateKey] = [...(next[agendaDateKey] ?? []), ...plannerProposal].sort((a, b) => a.time.localeCompare(b.time));
      }
      for (const task of plannerRescheduleTasks.values()) {
        const dateKey = plannerRescheduleProposal?.find((item) => item.task?.id === task.id)?.dateKey;
        if (!dateKey) continue;
        next[dateKey] = [...(next[dateKey] ?? []), task].sort((a, b) => a.time.localeCompare(b.time));
      }
      return next;
    });
    setShowPlanner(false);
    setPlannerProposal(null);
    setPlannerRescheduleProposal(null);
    const firstRescheduledDate = plannerRescheduleProposal?.find((item) => item.task)?.dateKey;
    if (firstRescheduledDate) setAgendaDateKey(firstRescheduledDate);
  };
  const toggle = (id: number) => {
    const currentTasks = tasksByDate[agendaDateKey] ?? [];
    const target = currentTasks.find((task) => task.id === id);
    if (!target) return;
    const linkedGoals = taskGoalNames(target);
    if (linkedGoals.length) {
      const nextGoal = linkedGoals.find((name) => !taskGoalIsCompleted(target, name)) ?? linkedGoals[linkedGoals.length - 1];
      openCompletionForm(nextGoal, agendaDateKey, target.id);
      return;
    }
    const completedMinutes = Math.max(0, minutesFromTime(target.end) - minutesFromTime(target.time));
    const updatedTasks = currentTasks.map((task) => task.id === id
      ? { ...task, done: !target.done, actualMinutes: target.done ? 0 : completedMinutes }
      : task);
    setTasksByDate((current) => ({ ...current, [agendaDateKey]: updatedTasks }));
  };
  const unlinkActivity = (id: number) => {
    setTasksByDate((current) => ({
      ...current,
      [agendaDateKey]: (current[agendaDateKey] ?? []).map((task) => task.id === id ? {
        ...task,
        goalName: "",
        goalNames: [],
        completedGoalNames: [],
        actualMinutesByGoal: {},
      } : task),
    }));
  };
  const addActivity = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const title = activityTitle.trim();
    if (!title) {
      setFormError("Escribe un nombre para la actividad.");
      return;
    }
    const start = minutesFromTime(activityTime);
    const duration = Number(activityDuration);
    const finish = start + duration;
    if (finish >= 24 * 60) {
      setFormError("La actividad debe terminar antes de la medianoche.");
      return;
    }
    const overlaps = tasks.some((task) => {
      return start < minutesFromTime(task.end) && finish > minutesFromTime(task.time);
    });
    if (overlaps) {
      setFormError("Ese horario coincide con otra actividad. Elige otro momento para tu actividad.");
      return;
    }
    const newTask: AgendaTask = { id: Date.now(), time: activityTime, end: timeFromMinutes(finish), title, note: `Actividad personal · ${duration} min`, icon: "✦", color: "lime", done: false, goalName: activityGoalName, goalNames: activityGoalName ? [activityGoalName] : [], completedGoalNames: [], actualMinutes: 0, actualMinutesByGoal: {} };
    setTasksByDate((current) => ({
      ...current,
      [agendaDateKey]: [...(current[agendaDateKey] ?? []), newTask].sort((a, b) => a.time.localeCompare(b.time)),
    }));
    setActivityTitle("");
    setActivityGoalName("");
    setFormError("");
    setShowActivityForm(false);
  };
  const addGoal = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const days = Number(goalDays);
    const colors = ["lime", "blue", "peach", "yellow", "pink", "violet"];
    const normalizedName = goalName.trim();
    if (!normalizedName) {
      setGoalFormError("Escribe un nombre para el objetivo.");
      return;
    }
    if (goals.some((goal) => goal.name.toLocaleLowerCase() === normalizedName.toLocaleLowerCase() && goal.name !== editingGoalName)) {
      setGoalFormError("Ya tienes un objetivo con ese nombre. Elige otro nombre.");
      return;
    }
    if (editingGoalName !== null) {
      const previousName = editingGoalName;
      const nextName = normalizedName;
      const compatibleNames = goalCompatibleNames.filter((name) => name !== previousName && goals.some((goal) => goal.name === name));
      setGoals((current) => current.map((goal) => {
        if (goal.name === previousName) return {
          ...goal,
          name: nextName,
          detail: `Meta de hoy · ${goalMinutes} min${days > 1 ? ` · ${days} días por semana` : ""}`,
          dailyMinutes: Number(goalMinutes),
          total: days,
          compatibleGoalNames: compatibleNames,
        };
        const peerNames = goal.compatibleGoalNames.filter((name) => name !== previousName && name !== nextName);
        if (compatibleNames.includes(goal.name)) peerNames.push(nextName);
        return { ...goal, compatibleGoalNames: peerNames };
      }));
      setTasksByDate((current) => Object.fromEntries(Object.entries(current).map(([date, dayTasks]) => [date, dayTasks.map((task) => {
        const goalNames = taskGoalNames(task).map((name) => name === previousName ? nextName : name);
        const completedGoalNames = (task.completedGoalNames ?? (task.done ? taskGoalNames(task) : [])).map((name) => name === previousName ? nextName : name);
        const actualMinutesByGoal = { ...(task.actualMinutesByGoal ?? {}) };
        if (actualMinutesByGoal[previousName] !== undefined) {
          actualMinutesByGoal[nextName] = actualMinutesByGoal[previousName];
          delete actualMinutesByGoal[previousName];
        }
        return { ...task, goalName: goalNames[0] ?? "", goalNames, completedGoalNames, actualMinutesByGoal };
      })])));
      setEditingGoalName(null);
      setGoalName("");
      setGoalMinutes("30");
      setGoalDays("1");
      setGoalCompatibleNames([]);
      setShowGoalForm(false);
      return;
    }
    setGoals((current) => {
      const compatibleNames = goalCompatibleNames.filter((name) => current.some((goal) => goal.name === name));
      const newGoal: Goal = {
        name: normalizedName,
        detail: `Meta de hoy · ${goalMinutes} min${days > 1 ? ` · ${days} días por semana` : ""}`,
        dailyMinutes: Number(goalMinutes),
        value: 0,
        total: days,
        color: colors[current.length % colors.length],
        completedDates: [],
        completedMinutes: {},
        compatibleGoalNames: compatibleNames,
      };
      return [...current.map((goal) => compatibleNames.includes(goal.name)
        ? { ...goal, compatibleGoalNames: [...new Set([...goal.compatibleGoalNames, normalizedName])] }
        : goal), newGoal];
    });
    setGoalName("");
    setGoalMinutes("30");
    setGoalDays("1");
    setGoalCompatibleNames([]);
    setGoalFormError("");
    setShowGoalForm(false);
  };
  const openNewGoalForm = () => {
    setEditingGoalName(null);
    setGoalName("");
    setGoalMinutes("30");
    setGoalDays("1");
    setGoalCompatibleNames([]);
    setGoalFormError("");
    setShowGoalForm(true);
  };
  const openEditGoalForm = (goal: typeof initialGoals[number]) => {
    const minutes = String(goal.dailyMinutes);
    const days = goal.detail.match(/(\d+) días por semana/)?.[1] ?? String(goal.total);
    setEditingGoalName(goal.name);
    setGoalName(goal.name);
    setGoalMinutes(["15", "30", "40", "45", "60", "90", "120"].includes(minutes) ? minutes : "30");
    setGoalDays(["1", "2", "3", "4", "5", "6", "7"].includes(days) ? days : "1");
    setGoalCompatibleNames(goal.compatibleGoalNames ?? []);
    setGoalFormError("");
    setShowGoalForm(true);
  };
  const deleteGoal = async (name: string) => {
    if (!await confirmGoalDeletion(name)) return;
    setGoals((current) => current.filter((goal) => goal.name !== name).map((goal) => ({
      ...goal,
      compatibleGoalNames: goal.compatibleGoalNames.filter((compatibleName) => compatibleName !== name),
    })));
    setTasksByDate((current) => Object.fromEntries(Object.entries(current).map(([date, dayTasks]) => [date, dayTasks.map((task) => {
      const goalNames = taskGoalNames(task).filter((goalName) => goalName !== name);
      const completedGoalNames = (task.completedGoalNames ?? (task.done ? taskGoalNames(task) : [])).filter((goalName) => goalName !== name);
      const actualMinutesByGoal = { ...(task.actualMinutesByGoal ?? {}) };
      delete actualMinutesByGoal[name];
      return {
        ...task,
        goalName: goalNames[0] ?? "",
        goalNames,
        completedGoalNames,
        actualMinutesByGoal,
        done: goalNames.length ? goalNames.every((goalName) => completedGoalNames.includes(goalName)) : task.done,
      };
    })])));
    showSuccessToast("Objetivo eliminado");
  };
  const openCompletionForm = (goalName: string, dateKey = todayKey, taskId?: number) => {
    const goal = goals.find((item) => item.name === goalName);
    if (!goal) return;
    setCompletionEntry({ goalName, dateKey, taskId });
    const linkedTask = taskId ? (tasksByDate[dateKey] ?? []).find((task) => task.id === taskId) : undefined;
    const linkedGoalNames = linkedTask ? taskGoalNames(linkedTask) : [];
    const taskMinutes = linkedTask?.actualMinutesByGoal?.[goalName] ?? (linkedGoalNames.length === 1 ? linkedTask?.actualMinutes : undefined);
    setCompletionMinutes(String(taskMinutes || goal.completedMinutes[dateKey] || goal.dailyMinutes));
    setCompletionError("");
  };
  const syncGoalCompletionForDate = (goalName: string, dateKey: string, dayTasks: AgendaTask[]) => {
    const completedTasks = dayTasks.filter((task) => taskGoalNames(task).includes(goalName) && taskGoalIsCompleted(task, goalName));
    setGoals((current) => current.map((goal) => {
      if (goal.name !== goalName) return goal;
      if (!completedTasks.length) {
        const completedMinutes = { ...goal.completedMinutes };
        delete completedMinutes[dateKey];
        return { ...goal, completedDates: goal.completedDates.filter((date) => date !== dateKey), completedMinutes };
      }
      const minutes = completedTasks.reduce((sum, task) => sum + (task.actualMinutesByGoal?.[goalName] ?? task.actualMinutes ?? 0), 0);
      return {
        ...goal,
        completedDates: goal.completedDates.includes(dateKey) ? goal.completedDates : [...goal.completedDates, dateKey],
        completedMinutes: minutes > 0 ? { ...goal.completedMinutes, [dateKey]: minutes } : goal.completedMinutes,
      };
    }));
  };
  const saveGoalCompletion = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!completionEntry) return;
    const minutes = Number(completionMinutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      setCompletionError("Escribe un tiempo entre 1 y 1440 minutos.");
      return;
    }
    if (completionEntry.taskId) {
      const currentDayTasks = tasksByDate[completionEntry.dateKey] ?? [];
      const updatedDayTasks = currentDayTasks.map((task) => {
        if (task.id !== completionEntry.taskId) return task;
        const goalNames = taskGoalNames(task);
        const completedGoalNames = [...new Set([...(task.completedGoalNames ?? (task.done ? goalNames : [])), completionEntry.goalName])];
        const actualMinutesByGoal = { ...(task.actualMinutesByGoal ?? {}), [completionEntry.goalName]: minutes };
        const actualMinutes = Math.max(0, ...Object.values(actualMinutesByGoal));
        return {
          ...task,
          done: goalNames.length ? goalNames.every((name) => completedGoalNames.includes(name)) : true,
          completedGoalNames,
          actualMinutes,
          actualMinutesByGoal,
        };
      });
      setTasksByDate((current) => ({ ...current, [completionEntry.dateKey]: updatedDayTasks }));
      syncGoalCompletionForDate(completionEntry.goalName, completionEntry.dateKey, updatedDayTasks);
    } else {
      setGoals((current) => current.map((goal) => goal.name !== completionEntry.goalName ? goal : {
        ...goal,
        completedDates: goal.completedDates.includes(completionEntry.dateKey) ? goal.completedDates : [...goal.completedDates, completionEntry.dateKey],
        completedMinutes: { ...goal.completedMinutes, [completionEntry.dateKey]: minutes },
      }));
    }
    setCompletionEntry(null);
  };
  const markGoalPending = () => {
    if (!completionEntry) return;
    const currentDayTasks = tasksByDate[completionEntry.dateKey] ?? [];
    const updatedDayTasks = currentDayTasks.map((task) => {
      if (!taskGoalNames(task).includes(completionEntry.goalName) || (completionEntry.taskId && task.id !== completionEntry.taskId)) return task;
      const completedGoalNames = (task.completedGoalNames ?? (task.done ? taskGoalNames(task) : [])).filter((name) => name !== completionEntry.goalName);
      const actualMinutesByGoal = { ...(task.actualMinutesByGoal ?? {}) };
      delete actualMinutesByGoal[completionEntry.goalName];
      return {
        ...task,
        completedGoalNames,
        actualMinutesByGoal,
        actualMinutes: Math.max(0, ...Object.values(actualMinutesByGoal)),
        done: taskGoalNames(task).every((name) => completedGoalNames.includes(name)),
      };
    });
    setTasksByDate((current) => ({ ...current, [completionEntry.dateKey]: updatedDayTasks }));
    syncGoalCompletionForDate(completionEntry.goalName, completionEntry.dateKey, updatedDayTasks);
    setCompletionEntry(null);
  };

  const submitAuth = async (mode: AuthMode, email: string, password: string) => {
    if (!auth) {
      setAuthError("Firebase todavía no está configurado para esta app.");
      return false;
    }
    setAuthBusy(true);
    setAuthError("");
    try {
      if (mode === "create") await createUserWithEmailAndPassword(auth, email, password);
      else if (mode === "reset") await sendPasswordResetEmail(auth, email);
      else await signInWithEmailAndPassword(auth, email, password);
      return true;
    } catch (error) {
      setAuthError(authErrorMessage(error));
      return false;
    } finally {
      setAuthBusy(false);
    }
  };

  const closeAccountSession = async () => {
    if (!auth) return;
    try {
      await signOut(auth);
    } catch {
      setCloudError("No pudimos cerrar la sesión. Inténtalo de nuevo.");
    }
  };

  if (!firebaseConfigured) {
    return (
      <main className="auth-shell">
        <section className="auth-card" aria-labelledby="firebase-setup-title">
          <a className="auth-brand" href="#inicio"><img src="/mytime-calendar-check.svg" alt="" width="42" height="42" /><span>MyTime<small>TIEMPO CON INTENCIÓN</small></span></a>
          <span className="eyebrow">CONFIGURACIÓN INICIAL</span>
          <h1 id="firebase-setup-title">Conecta tu proyecto Firebase<span>.</span></h1>
          <p className="auth-description">Crea una app web en Firebase Console, copia .env.example como .env.local y añade allí los datos de configuración de Firebase.</p>
          <ol className="firebase-setup-list">
            <li>Activa Correo electrónico/contraseña en Authentication.</li>
            <li>Crea una base de datos de Cloud Firestore.</li>
            <li>Publica las reglas incluidas en firestore.rules.</li>
          </ol>
          <p className="auth-note">Después de guardar .env.local, reinicia el servidor de desarrollo.</p>
        </section>
      </main>
    );
  }

  if (!authLoaded || !tasksLoaded || !goalsLoaded) {
    return <main className="auth-shell"><p className="auth-loading">Preparando tu espacio…</p></main>;
  }

  if (!authUser) return <AuthScreen busy={authBusy} error={authError} onSubmit={submitAuth} />;

  if (!cloudLoaded) {
    return (
      <main className="auth-shell">
        <section className="auth-card" aria-live="polite">
          <a className="auth-brand" href="#inicio"><img src="/mytime-calendar-check.svg" alt="" width="42" height="42" /><span>MyTime<small>TIEMPO CON INTENCIÓN</small></span></a>
          <h1>{cloudError ? "No pudimos abrir tus datos" : "Cargando tu espacio"}<span>.</span></h1>
          <p className={cloudError ? "auth-error" : "auth-description"}>{cloudError || "Estamos sincronizando tu agenda y tus objetivos."}</p>
          {cloudError && <div className="auth-actions"><button className="primary-button" onClick={() => { setCloudError(""); setCloudLoaded(false); setCloudRetry((attempt) => attempt + 1); }}>Volver a intentar</button><button className="auth-text-button" onClick={() => void closeAccountSession()}>Cerrar sesión</button></div>}
        </section>
      </main>
    );
  }

  return (
    <main className="app-shell">
      <aside className={`sidebar ${showMobileMenu ? "mobile-menu-open" : ""}`} id="mobile-navigation">
        <a className="brand" href="#inicio"><img className="brand-mark" src="/mytime-calendar-check.svg" alt="" width="34" height="34" /><span>MyTime<small>TIEMPO CON INTENCIÓN</small></span></a>
        <div className="side-label">ESPACIO PERSONAL</div>
        <nav className="side-nav" aria-label="Navegación principal">
          <button className={`nav-link ${activeView === "agenda" ? "active" : ""}`} onClick={() => { setActiveView("agenda"); setShowMobileMenu(false); }}><span>▦</span> Mi agenda <kbd>⌘ 1</kbd></button>
          <button className={`nav-link ${activeView === "objectives" ? "active" : ""}`} onClick={() => { setActiveView("objectives"); setShowMobileMenu(false); }}><span>◎</span> Mis objetivos</button>
          <button className={`nav-link ${activeView === "weekly" || activeView === "monthly" || activeView === "annual" ? "active" : ""}`} onClick={() => { setActiveView("weekly"); setShowMobileMenu(false); }}><span>↗</span> Mi progreso</button>
        </nav>
        <div className="sidebar-bottom"><div className="quote-mark">“</div><p>Avanza a tu ritmo. Lo que importa también merece un espacio en tu día.</p><span>— MyTime</span><div className="profile"><div className="avatar">{authUser.email?.charAt(0).toLocaleUpperCase() ?? "M"}</div><div className="profile-copy"><strong>{authUser.email}</strong><small>Cuenta personal</small></div><button type="button" aria-label="Cerrar sesión" title="Cerrar sesión" onClick={() => void closeAccountSession()}>↪</button></div></div>
      </aside>
      {showMobileMenu && <button className="mobile-menu-backdrop" type="button" aria-label="Cerrar menú de navegación" onClick={() => setShowMobileMenu(false)} />}

      <section className="main-area" id="inicio">
        <header className="topbar"><button type="button" className={`mobile-menu-toggle ${showMobileMenu ? "is-open" : ""}`} aria-label={showMobileMenu ? "Cerrar menú" : "Abrir menú"} aria-expanded={showMobileMenu} aria-controls="mobile-navigation" onClick={() => setShowMobileMenu((open) => !open)}><span /><span /><span /></button><a className="mobile-brand" href="#inicio"><img src="/mytime-calendar-check.svg" alt="" width="34" height="34" /><span>MyTime</span></a><div className="breadcrumb"><span className="breadcrumb-context">Tu espacio</span><span>/</span> <strong>{activeView === "weekly" ? "Progreso semanal" : activeView === "monthly" ? "Progreso mensual" : activeView === "annual" ? "Progreso anual" : activeView === "objectives" ? "Mis objetivos" : "Agenda diaria"}</strong></div><div className="top-actions"><button type="button" className="theme-toggle" onClick={toggleTheme} aria-label={`Cambiar a modo ${theme === "dark" ? "claro" : "oscuro"}`} aria-pressed={theme === "dark"} title={`Modo ${theme === "dark" ? "oscuro" : "claro"}`}>{theme === "dark" ? "☀" : "☾"}<span>{theme === "dark" ? "Claro" : "Oscuro"}</span></button><details className="account-menu"><summary className="avatar avatar-small" aria-label="Abrir opciones de cuenta" title="Opciones de cuenta">{authUser.email?.charAt(0).toLocaleUpperCase() ?? "M"}</summary><div className="account-menu-panel"><span className="account-email">{authUser.email}</span><button type="button" className="account-install-button" onClick={() => void installMyTime()}><span aria-hidden="true">↓</span> Instalar MyTime</button><button type="button" onClick={() => void closeAccountSession()}>Cerrar sesión</button></div></details></div></header>
        <div className={`content-grid ${activeView !== "agenda" ? "weekly-view" : ""}`}>
          {activeView !== "agenda" ? (activeView === "objectives" ? <section className="weekly-progress-screen objectives-screen"><div className="eyebrow">PLANIFICA LO QUE TE IMPORTA</div><h1>Mis objetivos<span>.</span></h1><p className="subheading">Todos tus objetivos personales, reunidos en un solo lugar.</p><div className="objectives-toolbar"><div className="weekly-summary"><div><strong>{goals.length}</strong><span> objetivos activos</span></div><div><strong>{goals.filter((goal) => goal.completedDates.includes(todayKey)).length}</strong><span> {goals.filter((goal) => goal.completedDates.includes(todayKey)).length === 1 ? "objetivo completado" : "objetivos completados"} hoy</span></div></div><button className="primary-button" onClick={openNewGoalForm}><span>＋</span> Nuevo objetivo</button></div>{goals.length ? <div className="objectives-grid">{goals.map((goal) => { const doneToday = goal.completedDates.includes(todayKey); return <article className="objective-card" key={goal.name}><div className="objective-card-head"><div className={`goal-icon ${goal.color}`}>{goal.color === "lime" ? "↗" : goal.color === "blue" ? "文" : goal.color === "peach" ? "▤" : "✧"}</div><div className="goal-actions"><button aria-label={`Editar ${goal.name}`} title="Editar objetivo" onClick={() => openEditGoalForm(goal)}>✎</button><button aria-label={`Eliminar ${goal.name}`} title="Eliminar objetivo" onClick={() => void deleteGoal(goal.name)}>×</button></div></div><h2>{goal.name}</h2><p>{goal.detail}</p><div className="objective-card-progress"><div className="mini-track"><i className={goal.color} style={{ width: `${Math.min(weeklyGoalProgress(goal) / Math.max(goal.total, 1) * 100, 100)}%` }} /></div><span>{goal.value} de {goal.total} días por semana</span></div><button className={`objective-complete ${doneToday ? "done" : ""}`} onClick={() => openCompletionForm(goal.name)}>{doneToday ? `✓ Completado hoy · ${goal.completedMinutes[todayKey] ? formatMinutes(goal.completedMinutes[todayKey]) : "Anotar tiempo"}` : "○ Marcar como completado"}</button></article>; })}</div> : <div className="objectives-empty"><span>◎</span><h2>Aún no tienes objetivos</h2><p>Crea uno para empezar a organizar tu tiempo y seguir tu progreso.</p><button className="primary-button" onClick={openNewGoalForm}><span>＋</span> Crear mi primer objetivo</button></div>}<button className="secondary-button back-to-agenda" onClick={() => setActiveView("agenda")}>← Volver a mi agenda</button></section> : <section className="weekly-progress-screen"><div className="eyebrow">CONSTANCIA, DÍA A DÍA</div><h1>{activeView === "weekly" ? "Tu progreso semanal" : activeView === "monthly" ? "Tu progreso mensual" : "Tu progreso anual"}<span>.</span></h1><p className="subheading">Cada avance cuenta. Revisa el tiempo que has dedicado.</p><div className="progress-view-tabs"><button className={activeView === "weekly" ? "selected" : ""} onClick={() => setActiveView("weekly")}>Semana</button><button className={activeView === "monthly" ? "selected" : ""} onClick={() => setActiveView("monthly")}>Mes</button><button className={activeView === "annual" ? "selected" : ""} onClick={() => setActiveView("annual")}>Año</button></div>{activeView === "weekly" ? <><div className="weekly-summary"><div><strong>{weeklyCompletionCount}</strong><span> objetivos completados esta semana</span></div><div><strong>{formatMinutes(weeklyDedicatedMinutes)}</strong><span> tiempo dedicado</span></div><div><strong>{goals.length}</strong><span> objetivos activos</span></div></div><section className="monthly-time-chart weekly-time-chart"><div className="monthly-chart-heading"><div><span className="eyebrow">DISTRIBUCIÓN DEL TIEMPO</span><h2>Tiempo dedicado por objetivo</h2></div><span>Esta semana</span></div>{weeklyGoalTime.length ? <div className="monthly-chart-rows">{weeklyGoalTime.map((goal) => <div className="monthly-chart-row" key={goal.name}><div className="monthly-chart-label"><strong>{goal.name}</strong><span>{goal.minutes > 0 ? formatMinutes(goal.minutes) : "Sin tiempo anotado"}</span></div><div className="monthly-chart-track"><i className={goal.color} style={{ width: `${goal.minutes / weeklyGoalTimeMax * 100}%` }} /></div></div>)}</div> : <p className="monthly-chart-empty">Añade objetivos para ver el tiempo dedicado aquí.</p>}</section><div className="weekly-table-wrap"><table className="weekly-table"><thead><tr><th>OBJETIVO</th>{weeklyDays.map((day, index) => <th key={day} className={localDateKey(weekDates[index]) === todayKey ? "today-column" : ""}>{day}<small>{weekDates[index].getDate()}</small></th>)}<th>TIEMPO DEDICADO</th><th>AVANCE</th></tr></thead><tbody>{goals.map((goal) => { const weekCount = goal.completedDates.filter((date) => weekDates.some((day) => localDateKey(day) === date)).length; const weekMinutes = weekDates.reduce((sum, day) => sum + (goal.completedMinutes[localDateKey(day)] ?? 0), 0); return <tr key={goal.name}><th><span className={`goal-icon ${goal.color}`}>{goal.color === "lime" ? "↗" : goal.color === "blue" ? "文" : goal.color === "peach" ? "▤" : "✧"}</span><span>{goal.name}<small>{goal.detail}</small></span></th>{weekDates.map((day, index) => { const done = goal.completedDates.includes(localDateKey(day)); return <td key={index} className={localDateKey(weekDates[index]) === todayKey ? "today-column" : ""}><span className={`week-status ${done ? "status-done" : ""}`}>{done ? "✓" : "·"}</span></td>; })}<td><div className="weekly-goal-progress"><strong>{weekMinutes > 0 ? formatMinutes(weekMinutes) : "—"}</strong><span>anotados</span></div></td><td><div className="weekly-goal-progress"><strong>{weekCount}/{goal.total}</strong><span>{goal.total > 1 ? "días" : "hecho"}</span></div></td></tr>; })}</tbody></table>{goals.length === 0 && <div className="empty-goals">Aún no tienes objetivos. Puedes añadir uno desde <button onClick={() => { setActiveView("agenda"); setShowGoalForm(true); }}>Mis objetivos</button>.</div>}</div><div className="weekly-legend"><span><i className="status-done">✓</i> Objetivo completado</span><span><i>·</i> Pendiente</span></div></> : activeView === "monthly" ? <><div className="month-toolbar"><button aria-label="Mes anterior" onClick={() => setMonthOffset((offset) => offset - 1)}>‹</button><strong>{monthTitle}</strong><button aria-label="Mes siguiente" onClick={() => setMonthOffset((offset) => offset + 1)}>›</button><button className="month-today" onClick={() => setMonthOffset(0)}>Este mes</button><button className="history-toggle" onClick={() => setShowMonthlyHistory((show) => !show)}>{showMonthlyHistory ? "Ocultar historial" : "Ver historial del mes"}</button></div><div className="monthly-summary"><div><strong>{monthlyGoalCompletions.length}</strong><span> {monthlyGoalCompletions.length === 1 ? "objetivo completado" : "objetivos completados"} este mes</span></div><div><strong>{formatMinutes(monthlyDedicatedMinutes)}</strong><span> tiempo dedicado</span>{monthlyUnloggedCount > 0 && <small className="unlogged-time">{monthlyUnloggedCount} {monthlyUnloggedCount === 1 ? "objetivo completado" : "objetivos completados"} sin tiempo anotado</small>}</div><div><strong>{goals.length}</strong><span> objetivos activos</span></div></div><section className="monthly-time-chart"><div className="monthly-chart-heading"><div><span className="eyebrow">DISTRIBUCIÓN DEL TIEMPO</span><h2>Tiempo dedicado por objetivo</h2></div><span>{monthTitle}</span></div>{monthlyGoalTime.length ? <div className="monthly-chart-rows">{monthlyGoalTime.map((goal) => <div className="monthly-chart-row" key={goal.name}><div className="monthly-chart-label"><strong>{goal.name}</strong><span>{goal.minutes > 0 ? formatMinutes(goal.minutes) : "Sin tiempo anotado"}</span></div><div className="monthly-chart-track"><i className={goal.color} style={{ width: `${goal.minutes / monthlyGoalTimeMax * 100}%` }} /></div></div>)}</div> : <p className="monthly-chart-empty">Añade objetivos para ver el tiempo dedicado aquí.</p>}</section><div className="month-calendar"><div className="month-weekdays">{weeklyDays.map((day) => <span key={day}>{day}</span>)}</div><div className="month-grid">{monthCells.map((date, index) => { if (!date) return <div className="month-day empty" key={`empty-${index}`} />; const dateKey = localDateKey(date); const doneGoals = goals.filter((goal) => goal.completedDates.includes(dateKey)); return <div role="button" tabIndex={0} aria-pressed={selectedMonthDate === dateKey} aria-label={`Ver objetivos del ${date.getDate()}`} onClick={() => setSelectedMonthDate(dateKey)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") setSelectedMonthDate(dateKey); }} className={`month-day ${dateKey === todayKey ? "is-today" : ""} ${doneGoals.length ? "has-progress" : ""} ${selectedMonthDate === dateKey ? "selected-day" : ""}`} key={dateKey}><span className="month-day-number">{date.getDate()}</span>{doneGoals.length > 0 && <div className="month-day-progress"><strong>{doneGoals.length} {doneGoals.length === 1 ? "objetivo" : "objetivos"}</strong><div>{doneGoals.slice(0,3).map((goal) => <i className={goal.color} title={goal.name} key={goal.name} />)}{doneGoals.length > 3 && <small>+{doneGoals.length-3}</small>}</div></div>}</div>; })}</div></div>{selectedMonthDate && <section className="selected-date-goals"><div><span className="eyebrow">OBJETIVOS DEL DÍA</span><h2>{new Intl.DateTimeFormat("es", { weekday: "long", day: "numeric", month: "long" }).format(new Date(`${selectedMonthDate}T12:00:00`))}</h2></div><div className="selected-goal-list">{goals.length === 0 ? <p>Aún no hay objetivos para este día.</p> : goals.map((goal) => { const done = goal.completedDates.includes(selectedMonthDate); return <div className="selected-goal-row" key={goal.name} role="button" tabIndex={0} onClick={() => openCompletionForm(goal.name, selectedMonthDate)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") openCompletionForm(goal.name, selectedMonthDate); }}><span className={`goal-icon ${goal.color}`}>{goal.color === "lime" ? "↗" : goal.color === "blue" ? "文" : goal.color === "peach" ? "▤" : "✧"}</span><strong>{goal.name}</strong><span className={`selected-goal-status ${done ? "done" : ""}`}>{done ? `✓ ${goal.completedMinutes[selectedMonthDate] ? formatMinutes(goal.completedMinutes[selectedMonthDate]) : "Sin tiempo anotado"} · Editar` : "Pendiente · Anotar tiempo"}</span></div>; })}</div></section>}{showMonthlyHistory && <section className="monthly-history"><div className="history-heading"><div><span className="eyebrow">HISTORIAL DE OBJETIVOS</span><h2>Historial de {monthTitle}</h2></div><div className="history-filter"><label htmlFor="history-goal-filter">Objetivo</label><select id="history-goal-filter" value={activeHistoryGoalFilter} onChange={(event) => setHistoryGoalFilter(event.target.value)}><option value="">Todos</option>{goals.map((goal) => <option key={goal.name} value={goal.name}>{goal.name}</option>)}</select><span>{filteredMonthlyHistory.length} días</span></div></div>{filteredMonthlyHistory.length ? <div className="history-list">{filteredMonthlyHistory.map((dateKey) => { const date = new Date(`${dateKey}T12:00:00`); const completedGoals = goals.filter((goal) => goal.completedDates.includes(dateKey) && (!historyGoalFilter || goal.name === historyGoalFilter)); return <button className={`history-row ${selectedMonthDate === dateKey ? "current" : ""}`} key={dateKey} onClick={() => setSelectedMonthDate(dateKey)}><span className="history-date">{new Intl.DateTimeFormat("es", { weekday: "short", day: "numeric" }).format(date)}</span><span className="history-goals">{completedGoals.map((goal) => `${goal.name} · ${goal.completedMinutes[dateKey] ? formatMinutes(goal.completedMinutes[dateKey]) : "sin tiempo anotado"}`).join(" · ")}</span><span className="history-count">{completedGoals.length} {completedGoals.length === 1 ? "objetivo" : "objetivos"}</span><span className="history-arrow">→</span></button>; })}</div> : <p className="history-empty">{historyGoalFilter ? `No hay objetivos completados de ${historyGoalFilter} este mes.` : "Todavía no hay objetivos completados en este mes."}</p>}</section>}<div className="weekly-legend"><span><i className="status-done">✓</i> Día con objetivos completados</span><span>El punto de color identifica cada objetivo</span></div></> : <><div className="year-toolbar"><button aria-label="Año anterior" onClick={() => setYearOffset((offset) => offset - 1)}>‹</button><strong>{annualYear}</strong><button aria-label="Año siguiente" onClick={() => setYearOffset((offset) => offset + 1)}>›</button><button className="month-today" onClick={() => setYearOffset(0)}>Este año</button></div><div className="weekly-summary annual-summary"><div><strong>{formatMinutes(annualDedicatedMinutes)}</strong><span> tiempo dedicado</span></div><div><strong>{annualGoalTime.filter((goal) => goal.minutes > 0).length}</strong><span> objetivos con tiempo dedicado</span></div><div><strong>{annualGoalTime.reduce((sum, goal) => sum + goal.minutes, 0) > 0 ? goals.reduce((sum, goal) => sum + Object.keys(goal.completedMinutes).filter((date) => date.startsWith(annualPrefix)).length, 0) : 0}</strong><span> objetivos completados</span></div></div><section className="monthly-time-chart annual-time-chart"><div className="monthly-chart-heading"><div><span className="eyebrow">DISTRIBUCIÓN DEL TIEMPO</span><h2>Tiempo dedicado por objetivo</h2></div><span>Año {annualYear}</span></div>{annualGoalTime.length ? <div className="monthly-chart-rows">{annualGoalTime.map((goal) => <div className="monthly-chart-row" key={goal.name}><div className="monthly-chart-label"><strong>{goal.name}</strong><span>{goal.minutes > 0 ? formatMinutes(goal.minutes) : "Sin tiempo anotado"}</span></div><div className="monthly-chart-track"><i className={goal.color} style={{ width: `${goal.minutes / annualGoalTimeMax * 100}%` }} /></div></div>)}</div> : <p className="monthly-chart-empty">Añade objetivos para ver el tiempo dedicado aquí.</p>}</section></>}<button className="secondary-button back-to-agenda" onClick={() => setActiveView("agenda")}>← Volver a mi agenda</button></section>) : <>
          <section className="agenda-column" id="agenda">
            <div className="date-row"><div><div className="eyebrow">{agendaDateKey === todayKey ? (todayLabel || "AGENDA DIARIA") : agendaDateLabel}</div><h1>Un día a la vez<span>.</span></h1><p className="subheading">Un poco de intención puede cambiar todo tu día.</p></div><div className="date-controls"><button aria-label="Día anterior" onClick={() => moveAgendaDate(-1)}>‹</button><button className="today-button" onClick={() => setAgendaDateKey(todayKey)}>Hoy</button><button aria-label="Día siguiente" onClick={() => moveAgendaDate(1)}>›</button><button type="button" className="calendar-button" aria-label="Elegir fecha de agenda" title="Elegir fecha" onClick={openAgendaDatePicker}>▦</button><input ref={agendaDatePickerRef} className="agenda-date-picker" type="date" tabIndex={-1} value={agendaDateKey} aria-label="Seleccionar fecha de agenda" onChange={(event) => { if (event.target.value) setAgendaDateKey(event.target.value); }} /></div></div>
            <div className="day-summary"><div className="summary-count"><strong>{completed}<span> / {tasks.length}</span></strong><small>actividades completadas</small></div><div className="summary-progress"><div className="progress-track"><span style={{ width: `${progressPercent}%` }} /></div><div className="progress-caption"><span>Progreso de hoy</span><strong>{progressPercent}%</strong></div></div><div className="summary-flower">✳</div></div>
            <div className="section-head"><div><h2>Tu día</h2><span className="muted">{tasks.length} {tasks.length === 1 ? "actividad" : "actividades"} · {Math.floor(tasks.reduce((sum, task) => { const [sh, sm] = task.time.split(":").map(Number); const [eh, em] = task.end.split(":").map(Number); return sum + eh * 60 + em - sh * 60 - sm; }, 0) / 60)} h {tasks.reduce((sum, task) => { const [sh, sm] = task.time.split(":").map(Number); const [eh, em] = task.end.split(":").map(Number); return sum + eh * 60 + em - sh * 60 - sm; }, 0) % 60} min</span></div><div className="agenda-actions"><button className="secondary-button" onClick={openPlanner}>✦ <span>Planificación automática</span></button><button className="primary-button" onClick={() => { setFormError(""); setActivityGoalName(""); setShowActivityForm(true); }}><span>＋</span> Añadir actividad</button></div></div>
            <div className="timeline">{tasks.map((task, index) => {
              const linkedGoals = taskGoalNames(task);
              const allGoalsDone = linkedGoals.length > 0 && linkedGoals.every((name) => taskGoalIsCompleted(task, name));
              return <article className={`task-row ${task.done ? "task-done" : ""}`} key={task.id}><div className="time-label">{task.time}<small>{task.end}</small></div><div className="timeline-rail"><span className={`rail-dot ${task.done ? "checked" : ""}`}>{task.done ? "✓" : ""}</span>{index < tasks.length - 1 && <span className="rail-line" />}</div><div className={`task-card ${task.done ? "completed-card" : ""}`}><div className={`task-icon ${task.color}`}>{task.icon}</div><div className="task-copy"><h3>{task.title}{linkedGoals.length > 1 && <span className="together-tag">✦ COMBINADA</span>}</h3>{linkedGoals.length > 0 && <div className="task-goal-association" aria-label="Avance por objetivo">{linkedGoals.map((name) => {
                const isDone = taskGoalIsCompleted(task, name);
                return <button type="button" key={name} className={`goal-link-tag goal-progress-tag ${isDone ? "is-complete" : ""}`} onClick={() => openCompletionForm(name, agendaDateKey, task.id)} aria-label={`${isDone ? "Editar tiempo de" : "Completar"} ${name}`} title={`${name}: ${isDone ? "completado; editar tiempo" : "pendiente"}`}>{isDone ? "✓" : "○"} {name}</button>;
              })}<button type="button" className="unlink-goal-button" onClick={() => unlinkActivity(task.id)} aria-label={`Desvincular ${task.title} de sus objetivos`} title="Desvincular de los objetivos">Desvincular</button></div>}<p>{task.note}{linkedGoals.length > 0 && allGoalsDone && task.actualMinutes ? ` · ${formatMinutes(task.actualMinutes)} dedicados` : task.done && linkedGoals.length === 0 && task.actualMinutes ? ` · ${formatMinutes(task.actualMinutes)} dedicados` : ""}</p></div>{linkedGoals.length === 0 && <button onClick={() => toggle(task.id)} className={`check-button ${task.done ? "is-checked" : ""}`} aria-label={task.done ? `Marcar ${task.title} pendiente` : `Marcar ${task.title} completada`}>{task.done ? "✓" : ""}</button>}</div></article>;
            })}</div>{tasks.length === 0 && <div className="agenda-empty"><p>Este día todavía no tiene actividades.</p><button type="button" className="secondary-button" onClick={() => { setFormError(""); setActivityGoalName(""); setShowActivityForm(true); }}>＋ Añadir la primera actividad</button></div>}
            <div className="rest-note"><span>☼</span><div><strong>También hay espacio para descansar.</strong><small>El equilibrio también es parte del progreso.</small></div><span className="note-sparkle">✳</span></div>
          </section>

          <aside className="right-column">
            <section className="week-card" id="progreso"><div className="card-title"><div><span className="eyebrow">TU CONSTANCIA</span><h2>Esta semana</h2></div><button type="button" aria-label="Ver progreso semanal" title="Ver progreso semanal" onClick={() => setActiveView("weekly")}>↗</button></div><div className="week-days">{weekDates.map((day, index) => { const dateKey = localDateKey(day); const done = goals.some((goal) => goal.completedDates.includes(dateKey)); const isToday = dateKey === todayKey; const isSelected = dateKey === agendaDateKey; return <button type="button" className={`week-day ${isSelected ? "is-selected" : ""}`} key={dateKey} aria-pressed={isSelected} aria-current={isToday ? "date" : undefined} aria-label={`${weeklyDays[index]} ${day.getDate()}${isToday ? ", hoy" : ""}${done ? ", objetivos completados" : ""}`} onClick={() => { setAgendaDateKey(dateKey); setActiveView("agenda"); }}><span>{weeklyDays[index].slice(0, 2)}</span><b className={`${done ? "week-done" : ""} ${isToday ? "week-today" : ""} ${isSelected ? "week-selected" : ""}`}>{done ? "✓" : day.getDate()}</b></button>; })}</div><div className="week-foot"><span><i /> {weeklyCompletedDays} {weeklyCompletedDays === 1 ? "día con objetivos cumplidos" : "días con objetivos cumplidos"}</span><a href="#progreso" onClick={(event) => { event.preventDefault(); setActiveView("weekly"); }}>Ver progreso →</a></div></section>
            <section className="goals-card" id="objetivos"><div className="card-title"><div><span className="eyebrow">PASO A PASO</span><h2>Objetivos de hoy</h2></div><button aria-label="Añadir objetivo" onClick={openNewGoalForm}>＋</button></div><div className="goal-list">{goals.map((goal) => { const doneToday = goal.completedDates.includes(todayKey); return <div className={`goal-item ${doneToday ? "goal-completed" : ""}`} key={goal.name}><button className={`goal-check ${doneToday ? "is-done" : ""}`} aria-label={doneToday ? `Marcar ${goal.name} pendiente` : `Marcar ${goal.name} completado`} onClick={() => openCompletionForm(goal.name)}>{doneToday ? "✓" : ""}</button><div className={`goal-icon ${goal.color}`}>{goal.color === "lime" ? "↗" : goal.color === "blue" ? "文" : goal.color === "peach" ? "▤" : "✧"}</div><div className="goal-info"><div className="goal-top"><strong>{goal.name}</strong><small>{weeklyGoalProgress(goal)}/{goal.total}</small></div><span>{goal.detail}</span><div className="mini-track"><i className={goal.color} style={{ width: `${Math.min(weeklyGoalProgress(goal) / Math.max(goal.total, 1) * 100, 100)}%` }} /></div></div><div className="goal-actions"><button aria-label={`Editar ${goal.name}`} title="Editar objetivo" onClick={() => openEditGoalForm(goal)}>✎</button><button aria-label={`Eliminar ${goal.name}`} title="Eliminar objetivo" onClick={() => void deleteGoal(goal.name)}>×</button></div></div>; })}</div><button className="all-goals" onClick={openNewGoalForm}>Añadir otro objetivo <span>＋</span></button></section>
            <section className="focus-card"><span className="focus-icon">✦</span><span className="eyebrow">UN RECORDATORIO</span><p>No tienes que hacerlo todo hoy. Solo dar el siguiente paso.</p><span className="focus-line" /></section>
          </aside>
          </>}
        </div>
        <footer className="page-footer"><span>Hecho para avanzar a tu ritmo.</span><span className={cloudError ? "sync-error" : "sync-status"} role={cloudError ? "alert" : "status"}>{cloudError || (cloudSaving ? "Guardando tus cambios…" : "Tus cambios están sincronizados.")}</span><span>MYTIME <i>✳</i></span></footer>
      </section>
      {showActivityForm && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowActivityForm(false); }}><section className="activity-modal" role="dialog" aria-modal="true" aria-labelledby="activity-modal-title"><div className="modal-heading"><div><span className="eyebrow">TU AGENDA DE HOY</span><h2 id="activity-modal-title">Añadir actividad</h2></div><button type="button" className="modal-close" onClick={() => setShowActivityForm(false)} aria-label="Cerrar">×</button></div><p className="modal-description">Elige qué quieres hacer y reserva un espacio para ello.</p><form onSubmit={addActivity}><label>Nombre de la actividad<input autoFocus required maxLength={60} value={activityTitle} onChange={(event) => setActivityTitle(event.target.value)} placeholder="Ej. Practicar guitarra" /></label><label>Relacionar con un objetivo (opcional)<select value={activityGoalName} onChange={(event) => setActivityGoalName(event.target.value)}><option value="">Sin objetivo asociado</option>{goals.map((goal) => <option key={goal.name} value={goal.name}>{goal.name}</option>)}</select></label><div className="form-row"><label>Hora de inicio<input required type="time" value={activityTime} onChange={(event) => setActivityTime(event.target.value)} /></label><label>Duración<select value={activityDuration} onChange={(event) => setActivityDuration(event.target.value)}><option value="15">15 minutos</option><option value="30">30 minutos</option><option value="45">45 minutos</option><option value="60">1 hora</option><option value="90">1 hora 30 min</option><option value="120">2 horas</option></select></label></div>{formError && <p className="form-error" role="alert">{formError}</p>}<div className="modal-actions"><button type="button" className="cancel-button" onClick={() => setShowActivityForm(false)}>Cancelar</button><button type="submit" className="primary-button">Añadir a mi día</button></div></form></section></div>}
      {showGoalForm && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowGoalForm(false); }}><section className="activity-modal" role="dialog" aria-modal="true" aria-labelledby="goal-modal-title"><div className="modal-heading"><div><span className="eyebrow">OBJETIVOS PERSONALES</span><h2 id="goal-modal-title">{editingGoalName ? "Editar objetivo" : "Añadir objetivo"}</h2></div><button type="button" className="modal-close" onClick={() => setShowGoalForm(false)} aria-label="Cerrar">×</button></div><p className="modal-description">Elige cuánto tiempo quieres dedicarle y cuántos días por semana.</p><form onSubmit={addGoal}><label>Nombre del objetivo<input autoFocus required maxLength={60} value={goalName} onChange={(event) => { setGoalName(event.target.value); setGoalFormError(""); }} placeholder="Ej. Aprender guitarra" /></label><div className="form-row"><label>Tiempo diario<select value={goalMinutes} onChange={(event) => setGoalMinutes(event.target.value)}><option value="15">15 minutos</option><option value="30">30 minutos</option><option value="40">40 minutos</option><option value="45">45 minutos</option><option value="60">1 hora</option><option value="90">1 hora 30 min</option><option value="120">2 horas</option></select></label><label>Días por semana<select value={goalDays} onChange={(event) => setGoalDays(event.target.value)}>{[1,2,3,4,5,6,7].map((days) => <option key={days} value={days}>{days} {days === 1 ? "día" : "días"}</option>)}</select></label></div><fieldset className="goal-combinations"><legend>Se puede combinar con</legend><p>Solo se combinarán objetivos que autorices aquí.</p>{goals.filter((goal) => goal.name !== editingGoalName).length ? goals.filter((goal) => goal.name !== editingGoalName).map((goal) => <label className="goal-combination-option" key={goal.name}><input type="checkbox" checked={goalCompatibleNames.includes(goal.name)} onChange={(event) => setGoalCompatibleNames((current) => event.target.checked ? [...new Set([...current, goal.name])] : current.filter((name) => name !== goal.name))} /><span>{goal.name}</span><small>{formatMinutes(goal.dailyMinutes)}</small></label>) : <small className="goal-combinations-empty">Añade otro objetivo para configurar una combinación.</small>}</fieldset>{goalFormError && <p className="form-error" role="alert">{goalFormError}</p>}<div className="modal-actions"><button type="button" className="cancel-button" onClick={() => setShowGoalForm(false)}>Cancelar</button><button type="submit" className="primary-button">{editingGoalName ? "Guardar cambios" : "Guardar objetivo"}</button></div></form></section></div>}
      {completionEntry && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setCompletionEntry(null); }}><section className="activity-modal" role="dialog" aria-modal="true" aria-labelledby="completion-modal-title"><div className="modal-heading"><div><span className="eyebrow">REGISTRAR TIEMPO</span><h2 id="completion-modal-title">{completionEntry.taskId ? `Completar objetivo · ${completionEntry.goalName}` : completionEntry.goalName}</h2></div><button type="button" className="modal-close" onClick={() => setCompletionEntry(null)} aria-label="Cerrar">×</button></div><p className="modal-description">¿Cuánto tiempo dedicaste el {new Intl.DateTimeFormat("es", { day: "numeric", month: "long" }).format(new Date(`${completionEntry.dateKey}T12:00:00`))}?</p><form onSubmit={saveGoalCompletion}><label>Tiempo dedicado (minutos)<input autoFocus required type="number" min="1" max="1440" step="1" value={completionMinutes} onChange={(event) => setCompletionMinutes(event.target.value)} /></label><p className="completion-target">Tiempo objetivo: {formatMinutes(goals.find((goal) => goal.name === completionEntry.goalName)?.dailyMinutes ?? 30)}</p>{completionError && <p className="form-error" role="alert">{completionError}</p>}<div className="modal-actions">{canMarkCompletionPending && <button type="button" className="cancel-button" onClick={markGoalPending}>Marcar pendiente</button>}<button type="button" className="cancel-button" onClick={() => setCompletionEntry(null)}>Cancelar</button><button type="submit" className="primary-button">{completionEntry.taskId ? "Guardar objetivo" : "Guardar tiempo"}</button></div></form></section></div>}
      {installHelp && <div className="modal-backdrop install-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setInstallHelp(null); }}><section className="activity-modal install-modal" role="dialog" aria-modal="true" aria-labelledby="install-modal-title"><div className="modal-heading"><div><span className="eyebrow">MYTIME EN TU MÓVIL</span><h2 id="install-modal-title">{installHelp === "installed" ? "Ya tienes MyTime" : "Instalar MyTime"}</h2></div><button type="button" className="modal-close" onClick={() => setInstallHelp(null)} aria-label="Cerrar">×</button></div>{installHelp === "ios" ? <><p className="modal-description">Para añadir MyTime a tu pantalla de inicio:</p><ol className="install-steps"><li>Toca <strong>Compartir</strong> en Safari.</li><li>Elige <strong>Añadir a pantalla de inicio</strong>.</li><li>Confirma con <strong>Añadir</strong>.</li></ol></> : installHelp === "android" ? <><p className="modal-description">En el menú de tu navegador:</p><ol className="install-steps"><li>Abre el menú <strong>⋮</strong> del navegador.</li><li>Toca <strong>Instalar app</strong> o <strong>Añadir a pantalla principal</strong>.</li><li>Confirma para añadir MyTime al inicio.</li></ol></> : <p className="modal-description">Abre MyTime desde la pantalla de inicio de tu móvil.</p>}<div className="modal-actions"><button type="button" className="primary-button" autoFocus onClick={() => setInstallHelp(null)}>Entendido</button></div></section></div>}
      {showPlanner && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowPlanner(false); }}>
        <section className="activity-modal planner-modal" role="dialog" aria-modal="true" aria-labelledby="planner-title">
          <div className="modal-heading"><div><span className="eyebrow">PLANIFICACIÓN DIARIA</span><h2 id="planner-title">Proponer horarios</h2></div><button type="button" className="modal-close" onClick={() => setShowPlanner(false)} aria-label="Cerrar">×</button></div>
          <p className="modal-description">Elige tu horario disponible. Revisarás cada propuesta antes de añadirla a la agenda. Los objetivos compatibles compartirán un bloque del tiempo más largo; podrás registrar el avance de cada uno por separado.</p>
          <div className="planner-window">
            <label>Disponible desde<input type="time" value={plannerStart} onChange={(event) => { setPlannerStart(event.target.value); setPlannerProposal(null); setPlannerUnscheduled([]); setPlannerRescheduleProposal(null); setPlannerError(""); }} /></label>
            <label>Hasta<input type="time" value={plannerEnd} onChange={(event) => { setPlannerEnd(event.target.value); setPlannerProposal(null); setPlannerUnscheduled([]); setPlannerRescheduleProposal(null); setPlannerError(""); }} /></label>
          </div>
          <button type="button" className="secondary-button planner-generate" onClick={generatePlannerProposal}>Calcular propuesta</button>
          {plannerError && <p className="form-error" role="alert">{plannerError}</p>}
          {plannerProposal !== null && <div className="planner-results" aria-live="polite">
            {plannerProposal.length > 0 ? <><strong>Para el {agendaDateLabel.toLocaleLowerCase("es")}:</strong><ul>{plannerProposal.map((task) => <li key={task.id}><span>{task.time}–{task.end}</span> {task.title}</li>)}</ul></> : plannerUnscheduled.length === 0 ? <p>No hay objetivos pendientes de planificar para este día.</p> : null}
            {plannerUnscheduled.length > 0 && <p className="planner-unscheduled">No cupieron en este horario: {plannerUnscheduled.join(", ")}. Puedes dejarlos pendientes o proponerles otra fecha.</p>}
          </div>}
          {plannerProposal !== null && plannerUnscheduled.length > 0 && <section className="planner-reschedule" aria-label="Reprogramar objetivos sin horario">
            <strong>Elige una fecha para cada actividad</strong>
            <p className="planner-reschedule-intro">Puedes asignarles días distintos; revisaremos cada horario antes de añadirlo.</p>
            <div className="planner-reschedule-list">{plannerUnscheduled.map((goalName) => {
              const item = plannerRescheduleProposal?.find((proposal) => proposal.goalName === goalName);
              const itemDate = plannerDestinationDates[goalName] ?? "";
              const dateLabel = itemDate ? new Intl.DateTimeFormat("es", { weekday: "long", day: "numeric", month: "long" }).format(new Date(`${itemDate}T12:00:00`)) : "";
              return <div className="planner-reschedule-item" key={goalName}><label>{goalName}<input type="date" min={plannerMinimumDate} value={itemDate} onChange={(event) => { setPlannerDestinationDates((dates) => ({ ...dates, [goalName]: event.target.value })); setPlannerRescheduleProposal(null); setPlannerError(""); }} /></label>{item?.task && <small>{dateLabel}: {item.task.time}–{item.task.end}</small>}{item?.issue === "noFit" && <small className="planner-item-issue">No cupo ese día; prueba otra fecha o amplía el horario.</small>}{item?.issue === "unavailable" && <small className="planner-item-issue">Ya está completado, programado o alcanzó su frecuencia semanal.</small>}</div>;
            })}</div>
            <button type="button" className="secondary-button planner-generate" onClick={generateRescheduleProposal}>Buscar horarios para estas fechas</button>
            {plannerRescheduleProposal !== null && <div className="planner-results" aria-live="polite">
              {plannerRescheduleProposal.some((item) => item.task) ? <p>Revisa los horarios sugeridos junto a cada actividad. Solo se añadirán las que sí encontraron espacio.</p> : <p>No se encontró espacio para ninguna actividad. Cambia sus fechas o amplía el horario.</p>}
            </div>}
          </section>}
          <div className="modal-actions"><button type="button" className="cancel-button" onClick={() => setShowPlanner(false)}>Cancelar</button><button type="button" className="primary-button" disabled={plannerPlannedCount === 0} onClick={applyPlannerProposal}>Añadir {plannerPlannedCount} {plannerPlannedCount === 1 ? "actividad" : "actividades"}</button></div>
        </section>
      </div>}
    </main>
  );
}
