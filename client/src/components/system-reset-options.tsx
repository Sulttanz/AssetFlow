import type { SystemDataResetOptions } from "@shared/system-data-reset";
import { useLanguage } from "@/hooks/use-language";

export function SystemResetOptions({ value, onChange, disabled }: {
  value: SystemDataResetOptions;
  onChange: (value: SystemDataResetOptions) => void;
  disabled?: boolean;
}) {
  const { language } = useLanguage();
  const ar = language === "ar";
  const fields = [
    { key: "keepUsers", label: ar ? "حسابات المستخدمين" : "User accounts",
      keep: ar ? "الاحتفاظ بالمستخدمين (آمن)" : "Keep Users (safe default)",
      remove: ar ? "حذف المستخدمين باستثناء حسابك الحالي" : "Remove Users except your signed-in account" },
    { key: "keepEmployees", label: ar ? "الموظفون" : "Employees",
      keep: ar ? "الاحتفاظ بالموظفين" : "Keep Employees",
      remove: ar ? "حذف الموظفين" : "Remove Employees" },
    { key: "keepAssets", label: ar ? "نطاق إعادة التعيين" : "Reset scope",
      keep: ar ? "الاحتفاظ بالأصول — مسح التذاكر والتسليمات والإسنادات فقط" : "Keep Assets — clear tickets, handovers and assignments only",
      remove: ar ? "إعادة تعيين كاملة — حذف الأصول والبيانات التشغيلية" : "Full reset — remove assets and operational workspace data" },
  ] as const;
  return <div className="space-y-3 text-start" dir={ar ? "rtl" : "ltr"}>
    {fields.map(field => <div key={field.key} className="space-y-1">
      <label htmlFor={`reset-${field.key}`} className="text-sm font-medium">{field.label}</label>
      <select id={`reset-${field.key}`} value={String(value[field.key])} disabled={disabled}
        className="block w-full min-w-0 rounded-md border border-input bg-background px-2 py-2 text-sm text-foreground"
        onChange={event => onChange({ ...value, [field.key]: event.target.value === "true" })}>
        <option value="true">{field.keep}</option><option value="false">{field.remove}</option>
      </select>
    </div>)}
    <p role="status" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
      {ar ? "لا يمكن التراجع. " : "Cannot be undone. "}
      {value.keepAssets
        ? (ar ? "تُحفظ الأصول ومساحات العمل الأخرى؛ تُمسح التذاكر والتسليمات والإسنادات وتصبح الأصول متاحة دون عهدة. " : "Inventory and other workspaces stay intact; tickets, handovers and assignments are cleared and assets become unassigned/available. ")
        : (ar ? "تُحذف السجلات التشغيلية والمشاريع والأصول والسجلات السابقة. " : "Operational records, projects, assets and previous audit history are deleted. ")}
      {value.keepUsers
        ? (ar ? "تُحفظ جميع الحسابات وأدوارها. " : "All accounts and their roles are kept. ")
        : (ar ? "تُحذف الحسابات الأخرى وأدوارها وجلساتها؛ يُحفظ حسابك الحالي. " : "Other accounts, their role assignments and sessions are removed; your signed-in account is kept. ")}
      {value.keepEmployees
        ? (ar ? "تُحفظ سجلات الموظفين. " : "Employee directory records are kept. ")
        : (ar ? "تُحذف سجلات الموظفين وتُفصل روابطها. " : "Employees are removed and their references detached. ")}
      {ar ? "تُحفظ الأدوار والصلاحيات والإعدادات والقوائم المحمية والكتالوجات وأدلة النظام." : "RBAC definitions, settings, protected dropdowns, catalogs and System Manual guides are preserved."}
    </p>
  </div>;
}
