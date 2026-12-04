"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Button, Card, DatePicker, Image, Select, Space, Statistic, Switch, Table, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import dayjs, { type Dayjs } from "dayjs";
import { AdminPageContainer } from "@/components/admin/AdminPageContainer";
import { kyivDay } from "@/lib/photoReport";
import type { BreadActRow, BreadSummary } from "@/lib/admin/breadWriteoffs";

type Payload = {
  rows: BreadActRow[];
  summary: BreadSummary;
  stores: Array<{ id: number; name: string }>;
};

const SOURCE_LABEL: Record<BreadActRow["source"], string> = {
  home_store: "свій",
  replacement_permission: "заміна",
  admin: "адмін",
};

const ERROR_TEXT: Record<string, string> = {
  not_installed: "Розділ ще не активовано: міграцію 061_bread_writeoffs не застосовано.",
  too_many_rows: "Забагато актів за період (понад 1000). Звузьте період або оберіть магазин.",
  invalid_range: "Некоректний період (до 93 днів).",
  forbidden: "Немає доступу.",
};

const STATUS_LABEL: Record<BreadActRow["status"], string> = {
  posted: "Проведено",
  failed: "Помилка Poster",
  uncertain: "Перевіряється",
  posting: "Проводиться",
  cancelled: "Скасовано",
};

function statusLabel(row: BreadActRow): string {
  if (row.status === "posted" && row.dry_run) return "Сухий прогін";
  if (row.status === "posted" && row.last_error === "readback_mismatch") return "Проведено, розбіжність з Poster";
  if (row.status === "posted" && row.last_error === "route_not_unique") return "Проведено, на маршруті кілька переміщень";
  if (row.status === "uncertain" && row.last_error === "route_conflict") return "Зупинено: інше переміщення на маршруті";
  if (row.status === "posted" && row.last_error === "readback_unavailable") return "Проведено, не звірено";
  return STATUS_LABEL[row.status];
}

function statusTag(row: BreadActRow) {
  if (row.status === "posted") {
    if (row.dry_run) return <Tag color="warning">Сухий прогін</Tag>;
    // Chain check 5: the Poster moving was read back after creation.
    if (row.last_error === "readback_mismatch") return <Tag color="error">Розбіжність з Poster</Tag>;
    if (row.last_error === "readback_unavailable") return <Tag color="orange">Не звірено з Poster</Tag>;
    // Acceptance also reads the route: exactly one moving that day, ours.
    if (row.last_error === "route_not_unique") return <Tag color="error">Кілька переміщень на маршруті</Tag>;
    return <Tag color="success">Проведено</Tag>;
  }
  if (row.status === "failed") return <Tag color="error">Помилка Poster</Tag>;
  if (row.status === "uncertain" && row.last_error === "route_conflict") return <Tag color="error">Зупинено: конфлікт маршруту</Tag>;
  if (row.status === "uncertain") return <Tag color="processing">Перевіряється</Tag>;
  if (row.status === "cancelled") return <Tag>Скасовано</Tag>;
  return <Tag>Проводиться</Tag>;
}

function kyivDateTime(iso: string): string {
  return new Intl.DateTimeFormat("uk-UA", {
    timeZone: "Europe/Kyiv",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}

function csvCell(value: string | number | null): string {
  const s = value == null ? "" : String(value);
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function BreadWriteoffsWorkspace() {
  const today = kyivDay(new Date().toISOString());
  const [range, setRange] = useState<[string, string]>([dayjs(today).subtract(2, "day").format("YYYY-MM-DD"), today]);
  const [storeId, setStoreId] = useState<number | undefined>(undefined);
  const [overOnly, setOverOnly] = useState(false);
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ from: range[0], to: range[1] });
      if (storeId != null) params.set("store_id", String(storeId));
      if (overOnly) params.set("over_only", "1");
      const res = await fetch(`/api/admin/bread-writeoffs?${params.toString()}`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as Partial<Payload> & { error?: string };
      if (!res.ok) {
        setError(ERROR_TEXT[body.error ?? ""] ?? "Не вдалося завантажити акти.");
        setData(null);
        return;
      }
      setData(body as Payload);
    } catch {
      setError("Немає зв'язку з сервером.");
    } finally {
      setLoading(false);
    }
  }, [range, storeId, overOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  const exportCsv = useCallback(() => {
    if (!data) return;
    const head = ["Дата", "Магазин", "Джерело", "Автор", "Позиції", "Разом, шт", "Перевищень залишку", "Статус", "Poster", "Код акта"];
    const lines = data.rows.map((r) =>
      [
        kyivDateTime(r.created_at),
        r.store_name,
        SOURCE_LABEL[r.source],
        r.author_name,
        r.lines.map((l) => `${l.name} ${l.num}`).join(" · "),
        r.total_qty,
        r.over_stock_count,
        statusLabel(r),
        r.poster_moving_id,
        r.act_code,
      ].map(csvCell).join(";"),
    );
    const blob = new Blob([`﻿${[head.join(";"), ...lines].join("\n")}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `spysannia-khliba_${range[0]}_${range[1]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [data, range]);

  const columns: ColumnsType<BreadActRow> = useMemo(
    () => [
      { title: "Дата", dataIndex: "created_at", key: "created_at", width: 92, render: (v: string) => kyivDateTime(v) },
      { title: "Магазин", dataIndex: "store_name", key: "store_name", width: 120 },
      {
        title: "Джерело",
        key: "source",
        width: 100,
        render: (_, r) => (
          <span>
            {SOURCE_LABEL[r.source]}
            {r.author_name ? <div className="text-xs text-ink-500">{r.author_name}</div> : null}
          </span>
        ),
      },
      {
        title: "Позиції",
        key: "lines",
        render: (_, r) => r.lines.map((l) => `${l.name} ${l.num}`).join(" · "),
      },
      { title: "Разом", dataIndex: "total_qty", key: "total_qty", width: 70, align: "right", render: (v: number) => <b>{v}</b> },
      {
        title: "Залишок",
        key: "over",
        width: 120,
        render: (_, r) =>
          r.over_stock_count > 0 ? (
            <Tag color="warning" title={r.lines.filter((l) => l.over_stock).map((l) => `${l.name}: ${l.num} при залишку ${l.left_before ?? "?"}`).join("\n")}>
              {r.over_stock_count} поз. більше
            </Tag>
          ) : (
            "—"
          ),
      },
      { title: "Статус", key: "status", width: 130, render: (_, r) => statusTag(r) },
      {
        title: "Poster",
        key: "poster",
        width: 80,
        render: (_, r) => (r.poster_moving_id != null ? `#${r.poster_moving_id}` : "—"),
      },
      {
        title: "Фото",
        key: "photo",
        width: 72,
        render: (_, r) =>
          r.photo_url ? (
            <Image src={r.photo_url} width={48} height={36} style={{ objectFit: "cover", borderRadius: 4 }} alt={`Акт ${r.act_code}`} />
          ) : r.photo_deleted ? (
            <span className="text-xs text-ink-500">видалено</span>
          ) : (
            "—"
          ),
      },
    ],
    [],
  );

  const summary = data?.summary;

  return (
    <AdminPageContainer
      title="Списання хліба"
      subTitle="Акти переміщення зі складу магазину на склад «Списання ХЛІБА» (54)"
    >
      <div className="space-y-4">
        <Card>
          <Space wrap>
            <DatePicker.RangePicker
              value={[dayjs(range[0]), dayjs(range[1])]}
              format="DD.MM.YYYY"
              allowClear={false}
              onChange={(values) => {
                const v = values as [Dayjs | null, Dayjs | null] | null;
                if (v?.[0] && v?.[1]) setRange([v[0].format("YYYY-MM-DD"), v[1].format("YYYY-MM-DD")]);
              }}
            />
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="Усі магазини"
              className="min-w-[220px]"
              value={storeId}
              onChange={(v) => setStoreId(v ?? undefined)}
              options={(data?.stores ?? []).map((s) => ({ value: s.id, label: s.name }))}
            />
            <Space>
              <Switch checked={overOnly} onChange={setOverOnly} />
              <span>Лише з перевищенням залишку</span>
            </Space>
            <Button onClick={() => void load()}>Оновити</Button>
            <Button onClick={exportCsv} disabled={!data || data.rows.length === 0}>
              Експорт CSV
            </Button>
          </Space>
        </Card>

        {error ? <Alert type="error" showIcon message={error} /> : null}

        {summary ? (
          <>
            <div className="grid gap-3 md:grid-cols-4">
              <Card><Statistic title="Актів" value={summary.acts} /></Card>
              <Card><Statistic title="Списано, шт" value={summary.posted_qty} /></Card>
              <Card><Statistic title="Магазинів" value={summary.stores} /></Card>
              <Card>
                <Statistic
                  title="З перевищенням залишку"
                  value={summary.over_stock_acts}
                  valueStyle={summary.over_stock_acts > 0 ? { color: "rgb(var(--warning))" } : undefined}
                />
              </Card>
            </div>
            {summary.not_posted > 0 ? (
              <Alert
                type="warning"
                showIcon
                message={`Не проведено в Poster: ${summary.not_posted}. Продавчиня може натиснути «Повторити» в «Мої акти».`}
              />
            ) : null}
            {summary.readback_mismatch > 0 ? (
              <Alert
                type="error"
                showIcon
                message={`Розбіжність з Poster: ${summary.readback_mismatch} акт(ів) — переміщення в Poster відрізняється від акта (склад або позиції) або на маршруті магазин → «Списання ХЛІБА» за день більше одного переміщення. Перевірте в Poster вручну.`}
              />
            ) : null}
            {summary.readback_unverified > 0 ? (
              <Alert
                type="warning"
                showIcon
                message={`Не звірено з Poster: ${summary.readback_unverified} акт(ів) — переміщення створено, але прочитати його назад не вдалося. Перевірте номер переміщення в Poster.`}
              />
            ) : null}
            {summary.dry_run_acts > 0 ? (
              <Alert type="info" showIcon message={`Сухий прогін: ${summary.dry_run_acts} акт(ів) — у Poster не записані й у «Списано» не враховані.`} />
            ) : null}
            {summary.cancelled_acts > 0 ? (
              <Alert
                type="info"
                showIcon
                message={`Скасовано продавчинями: ${summary.cancelled_acts} — Poster їх не прийняв, у Poster нічого не записано; у показниках не враховані.`}
              />
            ) : null}
          </>
        ) : null}

        <Card title="Акти" styles={{ body: { padding: 0 } }}>
          <Table
            rowKey="id"
            loading={loading}
            columns={columns}
            dataSource={data?.rows ?? []}
            pagination={{ pageSize: 50, showSizeChanger: false }}
            scroll={{ x: 920 }}
            locale={{ emptyText: "Актів за період немає" }}
          />
          {summary && summary.products.length > 0 ? (
            <div className="px-5 py-3 text-sm text-ink-500">
              Підсумок за період (проведені): {summary.products.map((p) => `${p.name} ${p.qty}`).join(" · ")}
            </div>
          ) : null}
        </Card>
        <p className="text-sm text-ink-500">
          Лише перегляд. Скасувати списання можна вручну в Poster. Фото зберігаються 90 днів.
        </p>
      </div>
    </AdminPageContainer>
  );
}
