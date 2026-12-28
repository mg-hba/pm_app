import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { canUserDo } from '../../i18n';
import type {
  ApiKeyItem,
  CustomFieldDefinition,
  PersonnelMember,
  WebhookDeliveryItem,
  WebhookItem,
} from '../../types/pm';

interface IntegrationsBodyProps {
  initialCustomFields: CustomFieldDefinition[];
  initialWebhooks: WebhookItem[];
  initialDeliveries: WebhookDeliveryItem[];
  initialApiKeys: ApiKeyItem[];
  events: string[];
  entityTypes: Array<{ key: string; label: string }>;
  currentUser: PersonnelMember | null;
  onRegisterSave: (fn: () => Promise<void>) => void;
  onRegisterCancel: (fn: () => void) => void;
  onNotifySaved: (msg: string) => void;
  onNotifyError: (msg: string) => void;
  onCloseSelf: () => void;
}

export function IntegrationsBody({
  initialCustomFields,
  initialWebhooks,
  initialDeliveries,
  initialApiKeys,
  events,
  entityTypes,
  currentUser,
  onRegisterSave,
  onRegisterCancel,
  onNotifySaved,
  onNotifyError,
  onCloseSelf,
}: IntegrationsBodyProps) {
  const [tab, setTab] = useState<'custom_fields' | 'webhooks' | 'api_keys'>('custom_fields');
  const [fields, setFields] = useState<CustomFieldDefinition[]>(initialCustomFields);
  const [webhooks, setWebhooks] = useState<WebhookItem[]>(initialWebhooks);
  const [deliveries, setDeliveries] = useState<WebhookDeliveryItem[]>(initialDeliveries);
  const [apiKeys, setApiKeys] = useState<ApiKeyItem[]>(initialApiKeys);

  const canCreate = canUserDo(currentUser, 'integrations', 'create') || canUserDo(currentUser, 'integrations', 'edit');
  const canDelete = canUserDo(currentUser, 'integrations', 'delete');

  // Custom field form state
  const [cfEntity, setCfEntity] = useState(entityTypes[0]?.key || 'asset');
  const [cfKey, setCfKey] = useState('');
  const [cfLabelFa, setCfLabelFa] = useState('');
  const [cfLabelEn, setCfLabelEn] = useState('');
  const [cfType, setCfType] = useState<'text' | 'number' | 'date' | 'select' | 'boolean'>('text');
  const [cfOptions, setCfOptions] = useState('');
  const [cfRequired, setCfRequired] = useState(false);

  // Webhook form state
  const [whName, setWhName] = useState('');
  const [whUrl, setWhUrl] = useState('');
  const [whEvent, setWhEvent] = useState('*');
  const [whSecret, setWhSecret] = useState('');
  const [whMappingText, setWhMappingText] = useState('{"id": "external_id", "title": "subject"}');

  // API Key form state
  const [keyName, setKeyName] = useState('');
  const [keyScopes, setKeyScopes] = useState<string[]>(['read', 'export']);
  const [newlyCreatedToken, setNewlyCreatedToken] = useState<string | null>(null);

  const reloadAll = async () => {
    const [fRes, wRes, dRes, kRes] = await Promise.all([
      api.listCustomFields(),
      api.listWebhooks(),
      api.listWebhookDeliveries(),
      api.listApiKeys(),
    ]);
    setFields(fRes.items);
    setWebhooks(wRes.items);
    setDeliveries(dRes.items);
    setApiKeys(kRes.items);
  };

  useEffect(() => {
    onRegisterSave(async () => {
      await reloadAll();
      onNotifySaved('اطلاعات یکپارچه‌سازی به‌روزرسانی شد.');
    });
    onRegisterCancel(() => onCloseSelf());
  }, [onRegisterSave, onRegisterCancel, onCloseSelf]);

  const handleSaveCustomField = async () => {
    if (!cfKey.trim() || !cfLabelFa.trim()) {
      onNotifyError('کلید انگلیسی و عنوان فارسی فیلد سفارشی الزامی است.');
      return;
    }
    try {
      await api.saveCustomField({
        entity_type: cfEntity,
        field_key: cfKey.trim(),
        label_fa: cfLabelFa.trim(),
        label_en: cfLabelEn.trim(),
        field_type: cfType,
        options: cfOptions,
        is_required: cfRequired,
      });
      setCfKey('');
      setCfLabelFa('');
      setCfLabelEn('');
      setCfOptions('');
      await reloadAll();
      onNotifySaved('فیلد سفارشی جدید ثبت شد.');
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ثبت فیلد سفارشی');
    }
  };

  const handleSaveWebhook = async () => {
    if (!whName.trim() || !whUrl.trim()) {
      onNotifyError('نام و آدرس وب‌هوک الزامی است.');
      return;
    }
    let parsedMap: Record<string, string> = {};
    if (whMappingText.trim()) {
      try {
        parsedMap = JSON.parse(whMappingText);
      } catch {
        onNotifyError('فرمت JSON نگاشت فیلدها نامعتبر است.');
        return;
      }
    }
    try {
      await api.saveWebhook({
        name: whName.trim(),
        target_url: whUrl.trim(),
        event_type: whEvent,
        secret_hmac: whSecret.trim(),
        field_mapping: parsedMap,
        is_active: true,
      });
      setWhName('');
      setWhUrl('');
      setWhSecret('');
      await reloadAll();
      onNotifySaved('وب‌هوک جدید ذخیره شد.');
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ذخیره وب‌هوک');
    }
  };

  const handleTestWebhook = async (id: number) => {
    try {
      const res = await api.testWebhook(id);
      await reloadAll();
      if (res.delivery.success) {
        onNotifySaved(`تست وب‌هوک موفق بود (HTTP ${res.delivery.response_status})`);
      } else {
        onNotifyError(`پاسخ وب‌هوک ناموفق (HTTP ${res.delivery.response_status}): ${res.delivery.response_body}`);
      }
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ارسال تست وب‌هوک');
    }
  };

  const handleCreateApiKey = async () => {
    if (!keyName.trim()) {
      onNotifyError('نام کلید API الزامی است.');
      return;
    }
    try {
      const res = await api.createApiKey(keyName.trim(), keyScopes);
      setNewlyCreatedToken(res.item.plaintext_token || null);
      setKeyName('');
      await reloadAll();
      onNotifySaved('کلید API ایجاد شد. توکن را همین الان کپی کنید.');
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ایجاد کلید API');
    }
  };

  return (
    <div className="space-y-4 text-xs">
      <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 dark:border-slate-800 pb-3">
        {[
          { id: 'custom_fields' as const, label: `فیلدهای سفارشی پویا (${fields.length})` },
          { id: 'webhooks' as const, label: `وب‌هوک‌های دوطرفه HMAC (${webhooks.length})` },
          { id: 'api_keys' as const, label: `کلیدهای API خارجی ERP/MES (${apiKeys.length})` },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3.5 py-2 rounded-lg font-semibold cursor-pointer ${
              tab === t.id
                ? 'bg-blue-700 text-white'
                : 'border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Custom Fields */}
      {tab === 'custom_fields' && (
        <div className="space-y-4">
          {canCreate && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 p-4 space-y-3">
              <div className="font-semibold text-slate-900 dark:text-slate-100">افزودن فیلد پویا بدون تغییر کد</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <label className="block space-y-1">
                  <span>موجودیت هدف</span>
                  <select
                    value={cfEntity}
                    onChange={(e) => setCfEntity(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    {entityTypes.map((et) => (
                      <option key={et.key} value={et.key}>
                        {et.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span>کلید سیستمی (انگلیسی)</span>
                  <input
                    type="text"
                    value={cfKey}
                    onChange={(e) => setCfKey(e.target.value)}
                    placeholder="voltage_rating"
                    dir="ltr"
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                  />
                </label>
                <label className="block space-y-1">
                  <span>نوع فیلد</span>
                  <select
                    value={cfType}
                    onChange={(e) => setCfType(e.target.value as typeof cfType)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    <option value="text">متنی</option>
                    <option value="number">عددی</option>
                    <option value="date">تاریخ</option>
                    <option value="select">لیست انتخابی</option>
                    <option value="boolean">بله / خیر</option>
                  </select>
                </label>
                <label className="block space-y-1">
                  <span>عنوان فارسی *</span>
                  <input
                    type="text"
                    value={cfLabelFa}
                    onChange={(e) => setCfLabelFa(e.target.value)}
                    placeholder="ولتاژ نامی (V)"
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </label>
                <label className="block space-y-1">
                  <span>عنوان انگلیسی</span>
                  <input
                    type="text"
                    value={cfLabelEn}
                    onChange={(e) => setCfLabelEn(e.target.value)}
                    placeholder="Rated Voltage (V)"
                    dir="ltr"
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </label>
                <label className="block space-y-1">
                  <span>گزینه‌ها (با کاما برای نوع select)</span>
                  <input
                    type="text"
                    value={cfOptions}
                    onChange={(e) => setCfOptions(e.target.value)}
                    placeholder="220V, 380V, 6.6kV"
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </label>
              </div>
              <div className="flex items-center justify-between pt-1">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={cfRequired} onChange={(e) => setCfRequired(e.target.checked)} />
                  <span>فیلد اجباری باشد</span>
                </label>
                <button
                  type="button"
                  onClick={() => void handleSaveCustomField()}
                  className="px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer"
                >
                  افزودن فیلد سفارشی
                </button>
              </div>
            </div>
          )}

          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-500">
                  <th className="py-2 px-3 text-right">موجودیت</th>
                  <th className="py-2 px-3 text-right">کلید</th>
                  <th className="py-2 px-3 text-right">عنوان فارسی / انگلیسی</th>
                  <th className="py-2 px-3 text-right">نوع</th>
                  <th className="py-2 px-3 text-left">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {fields.map((f) => (
                  <tr key={f.id}>
                    <td className="py-2 px-3 font-mono-tabular">{f.entity_type}</td>
                    <td className="py-2 px-3 font-mono-tabular text-blue-700 dark:text-blue-400">{f.field_key}</td>
                    <td className="py-2 px-3">
                      {f.label_fa} {f.label_en ? `(${f.label_en})` : ''}
                    </td>
                    <td className="py-2 px-3 font-mono-tabular">{f.field_type}</td>
                    <td className="py-2 px-3 text-left">
                      {canDelete && (
                        <button
                          type="button"
                          onClick={async () => {
                            await api.deleteCustomField(f.id);
                            await reloadAll();
                          }}
                          className="text-red-600 hover:underline cursor-pointer"
                        >
                          حذف
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {fields.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-slate-400">
                      هنوز فیلد سفارشی ثبت نشده است.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Webhooks */}
      {tab === 'webhooks' && (
        <div className="space-y-4">
          {canCreate && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 p-4 space-y-3">
              <div className="font-semibold text-slate-900 dark:text-slate-100">تعریف وب‌هوک خروجی با امضای HMAC-SHA256</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="block space-y-1">
                  <span>نام وب‌هوک *</span>
                  <input
                    type="text"
                    value={whName}
                    onChange={(e) => setWhName(e.target.value)}
                    placeholder="ERP Breakdown Sync"
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </label>
                <label className="block space-y-1">
                  <span>آدرس مقصد (URL) *</span>
                  <input
                    type="url"
                    value={whUrl}
                    onChange={(e) => setWhUrl(e.target.value)}
                    placeholder="https://erp.example.com/webhooks/pm"
                    dir="ltr"
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                  />
                </label>
                <label className="block space-y-1">
                  <span>رویداد سامانه</span>
                  <select
                    value={whEvent}
                    onChange={(e) => setWhEvent(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                  >
                    {events.map((ev) => (
                      <option key={ev} value={ev}>
                        {ev === '*' ? 'همه رویدادها (*)' : ev}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span>کلید محرمانه امضای HMAC (اختیاری)</span>
                  <input
                    type="text"
                    value={whSecret}
                    onChange={(e) => setWhSecret(e.target.value)}
                    placeholder="تولید خودکار در صورت خالی بودن"
                    dir="ltr"
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                  />
                </label>
                <label className="block space-y-1 sm:col-span-2">
                  <span>نگاشت فیلدهای خروجی (JSON Mapping)</span>
                  <input
                    type="text"
                    value={whMappingText}
                    onChange={(e) => setWhMappingText(e.target.value)}
                    dir="ltr"
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                  />
                </label>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => void handleSaveWebhook()}
                  className="px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer"
                >
                  ثبت وب‌هوک
                </button>
              </div>
            </div>
          )}

          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-500">
                  <th className="py-2 px-3 text-right">نام</th>
                  <th className="py-2 px-3 text-right">آدرس</th>
                  <th className="py-2 px-3 text-right">رویداد</th>
                  <th className="py-2 px-3 text-left">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {webhooks.map((w) => (
                  <tr key={w.id}>
                    <td className="py-2 px-3 font-medium">{w.name}</td>
                    <td className="py-2 px-3 font-mono-tabular break-all" dir="ltr">
                      {w.target_url}
                    </td>
                    <td className="py-2 px-3 font-mono-tabular">{w.event_type}</td>
                    <td className="py-2 px-3 text-left space-x-2 space-x-reverse whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => void handleTestWebhook(w.id)}
                        className="px-2 py-1 rounded border border-blue-600 text-blue-700 dark:text-blue-400 cursor-pointer"
                      >
                        تست ارسال
                      </button>
                      {canDelete && (
                        <button
                          type="button"
                          onClick={async () => {
                            await api.deleteWebhook(w.id);
                            await reloadAll();
                          }}
                          className="text-red-600 hover:underline cursor-pointer"
                        >
                          حذف
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {webhooks.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-6 text-center text-slate-400">
                      وب‌هوکی تعریف نشده است.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="space-y-2">
            <div className="font-semibold text-slate-700 dark:text-slate-200">تاریخچه ارسال وب‌هوک‌ها ({deliveries.length})</div>
            <div className="max-h-52 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-xl">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-500">
                    <th className="py-1.5 px-2 text-right">وب‌هوک</th>
                    <th className="py-1.5 px-2 text-right">رویداد</th>
                    <th className="py-1.5 px-2 text-right">کد وضعیت</th>
                    <th className="py-1.5 px-2 text-right">زمان</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {deliveries.map((d) => (
                    <tr key={d.id}>
                      <td className="py-1.5 px-2">{d.webhook_name}</td>
                      <td className="py-1.5 px-2 font-mono-tabular">{d.event_type}</td>
                      <td
                        className={`py-1.5 px-2 font-mono-tabular ${
                          d.success ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                        }`}
                      >
                        {d.response_status || 'ERR'}
                      </td>
                      <td className="py-1.5 px-2 font-mono-tabular">{d.delivered_at}</td>
                    </tr>
                  ))}
                  {deliveries.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-4 text-center text-slate-400">
                        تراکنش ارسالی ثبت نشده است.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* External API Keys */}
      {tab === 'api_keys' && (
        <div className="space-y-4">
          {canCreate && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 p-4 space-y-3">
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                ایجاد کلید API دارای سطح دسترسی (برای ERP / BI / MES)
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  type="text"
                  value={keyName}
                  onChange={(e) => setKeyName(e.target.value)}
                  placeholder="نام کلید (مثلاً: SAP ERP Sync)"
                  className="flex-1 min-w-52 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
                {['read', 'write', 'export'].map((sc) => (
                  <label key={sc} className="inline-flex items-center gap-1.5 cursor-pointer font-mono-tabular">
                    <input
                      type="checkbox"
                      checked={keyScopes.includes(sc)}
                      onChange={() =>
                        setKeyScopes((prev) => (prev.includes(sc) ? prev.filter((x) => x !== sc) : [...prev, sc]))
                      }
                    />
                    <span>{sc}</span>
                  </label>
                ))}
                <button
                  type="button"
                  onClick={() => void handleCreateApiKey()}
                  className="px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer"
                >
                  تولید کلید API
                </button>
              </div>
              {newlyCreatedToken && (
                <div className="rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-3 space-y-1">
                  <div className="font-semibold text-emerald-800 dark:text-emerald-300">
                    توکن یک‌بارمصرف صادر شد (دیگر نمایش داده نمی‌شود):
                  </div>
                  <div className="font-mono-tabular text-xs select-all break-all" dir="ltr">
                    Authorization: Bearer {newlyCreatedToken}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 p-3 text-[11px] font-mono-tabular text-slate-600 dark:text-slate-300 space-y-1" dir="ltr">
            <div>GET /api/v1/integrations/assets</div>
            <div>GET|POST /api/v1/integrations/work-orders</div>
            <div>GET|POST /api/v1/integrations/em-logs</div>
            <div>GET /api/v1/integrations/inventory</div>
            <div>GET /api/v1/integrations/export/&lt;section&gt;?format=xlsx</div>
          </div>

          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-500">
                  <th className="py-2 px-3 text-right">نام</th>
                  <th className="py-2 px-3 text-right">پیشوند</th>
                  <th className="py-2 px-3 text-right">محدوده</th>
                  <th className="py-2 px-3 text-right">وضعیت</th>
                  <th className="py-2 px-3 text-left">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {apiKeys.map((k) => (
                  <tr key={k.id}>
                    <td className="py-2 px-3 font-medium">{k.name}</td>
                    <td className="py-2 px-3 font-mono-tabular" dir="ltr">
                      {k.key_prefix}...
                    </td>
                    <td className="py-2 px-3 font-mono-tabular">{k.scopes.join(', ')}</td>
                    <td className="py-2 px-3">
                      <span className={k.is_active ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600'}>
                        {k.is_active ? 'فعال' : 'غیرفعال'}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-left space-x-2 space-x-reverse">
                      <button
                        type="button"
                        onClick={async () => {
                          await api.toggleApiKey(k.id, !k.is_active);
                          await reloadAll();
                        }}
                        className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                      >
                        {k.is_active ? 'غیرفعال‌سازی' : 'فعال‌سازی'}
                      </button>
                      {canDelete && (
                        <button
                          type="button"
                          onClick={async () => {
                            await api.deleteApiKey(k.id);
                            await reloadAll();
                          }}
                          className="text-red-600 hover:underline cursor-pointer"
                        >
                          حذف
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {apiKeys.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-slate-400">
                      کلید API ساخته نشده است.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
