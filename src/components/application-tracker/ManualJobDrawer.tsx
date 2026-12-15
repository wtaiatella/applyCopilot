"use client";

import React, { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Col,
  Drawer,
  Form,
  Input,
  InputNumber,
  Row,
  Select,
  Space,
  Spin,
  Switch,
} from "antd";
import MatchBadge from "@/components/jobs/MatchBadge";
import type { JobFacts } from "@/lib/validation/jobFactsSchema";
import type { ManualJobDTO, ManualJobSaveResponse } from "@/types/application";

export interface ManualJobDrawerProps {
  open: boolean;
  jobId?: string | null;
  onClose: () => void;
  onSaved: (result: ManualJobSaveResponse) => void;
}

interface ManualJobFormValues {
  title: string;
  company: string;
  url?: string;
  location?: string[];
  fullDescription?: string;
  mustHave?: string[];
  niceToHave?: string[];
  softSkills?: string[];
  seniority?: JobFacts["seniority"];
  yearsExperienceMin?: number | null;
  employmentType?: JobFacts["employmentType"];
  workMode?: JobFacts["workMode"];
  isWorldwide?: boolean;
  requiresUsWorkAuth?: boolean;
  providesRelocationVisa?: boolean;
  salaryMin?: number | null;
  salaryMax?: number | null;
  currency?: string;
  salaryPeriod?: JobFacts["salaryPeriod"];
}

function buildJobFactsFromValues(values: ManualJobFormValues): JobFacts {
  const trimmedCurrency = values.currency?.trim().toUpperCase();
  return {
    mustHave: values.mustHave ?? [],
    niceToHave: values.niceToHave ?? [],
    softSkills: values.softSkills ?? [],
    seniority: values.seniority ?? null,
    yearsExperienceMin:
      typeof values.yearsExperienceMin === "number"
        ? values.yearsExperienceMin
        : null,
    employmentType: values.employmentType ?? null,
    workMode: values.workMode ?? null,
    isWorldwide:
      typeof values.isWorldwide === "boolean" ? values.isWorldwide : null,
    requiresUsWorkAuth:
      typeof values.requiresUsWorkAuth === "boolean"
        ? values.requiresUsWorkAuth
        : null,
    providesRelocationVisa:
      typeof values.providesRelocationVisa === "boolean"
        ? values.providesRelocationVisa
        : null,
    location:
      values.location && values.location.length > 0
        ? values.location.join(", ")
        : null,
    salaryMin: typeof values.salaryMin === "number" ? values.salaryMin : null,
    salaryMax: typeof values.salaryMax === "number" ? values.salaryMax : null,
    currency:
      trimmedCurrency && trimmedCurrency.length === 3 ? trimmedCurrency : null,
    salaryPeriod: values.salaryPeriod ?? null,
  };
}

export default function ManualJobDrawer({
  open,
  jobId = null,
  onClose,
  onSaved,
}: ManualJobDrawerProps) {
  const [form] = Form.useForm<ManualJobFormValues>();
  const [createdJobId, setCreatedJobId] = useState<string | null>(null);
  const activeJobId = jobId ?? createdJobId;
  const [saving, setSaving] = useState(false);
  const [loadingJob, setLoadingJob] = useState(false);
  const [scraping, setScraping] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [scrapeWarning, setScrapeWarning] = useState<string | null>(null);
  const [saveResult, setSaveResult] = useState<ManualJobSaveResponse | null>(
    null,
  );

  useEffect(() => {
    if (!open || !jobId) {
      return;
    }

    let cancelled = false;
    const targetJobId = jobId;

    async function loadJob() {
      if (cancelled) return;
      setLoadingJob(true);
      setErrorMessage(null);
      setScrapeWarning(null);
      setSaveResult(null);

      try {
        const res = await fetch(`/api/jobs/${encodeURIComponent(targetJobId)}`);
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          if (!cancelled) {
            setErrorMessage(
              data?.error || "Failed to load manual job details.",
            );
          }
          return;
        }

        if (cancelled || !data) return;
        const job = data as ManualJobDTO;
        const facts = job.jobFacts;
        form.setFieldsValue({
          title: job.title,
          company: job.company,
          url: job.url ?? "",
          location: job.location ?? [],
          fullDescription: job.fullDescription ?? "",
          mustHave: facts?.mustHave ?? [],
          niceToHave: facts?.niceToHave ?? [],
          softSkills: facts?.softSkills ?? [],
          seniority:
            facts?.seniority ??
            (job.experienceLevel as JobFacts["seniority"]) ??
            undefined,
          yearsExperienceMin: facts?.yearsExperienceMin ?? null,
          employmentType:
            facts?.employmentType ??
            (job.jobType as JobFacts["employmentType"]) ??
            undefined,
          workMode:
            facts?.workMode ??
            (job.locationType as JobFacts["workMode"]) ??
            undefined,
          isWorldwide: Boolean(facts?.isWorldwide),
          requiresUsWorkAuth: Boolean(facts?.requiresUsWorkAuth),
          providesRelocationVisa: Boolean(facts?.providesRelocationVisa),
          salaryMin: facts?.salaryMin ?? job.salaryMin ?? null,
          salaryMax: facts?.salaryMax ?? job.salaryMax ?? null,
          currency: facts?.currency ?? job.currency ?? undefined,
          salaryPeriod:
            facts?.salaryPeriod ??
            (job.salaryPeriod as JobFacts["salaryPeriod"]) ??
            undefined,
        });
      } catch {
        if (!cancelled) {
          setErrorMessage("Failed to load manual job details.");
        }
      } finally {
        if (!cancelled) {
          setLoadingJob(false);
        }
      }
    }

    void Promise.resolve().then(loadJob);
    return () => {
      cancelled = true;
    };
  }, [open, jobId, form]);

  const handleClose = () => {
    setCreatedJobId(null);
    setErrorMessage(null);
    setScrapeWarning(null);
    setSaveResult(null);
    form.resetFields();
    onClose();
  };

  const handleScrapeUrl = async () => {
    setErrorMessage(null);
    setScrapeWarning(null);
    try {
      await form.validateFields(["url"]);
    } catch {
      return;
    }

    const rawUrl = form.getFieldValue("url")?.trim();
    if (!rawUrl) {
      setScrapeWarning("Please enter a job posting URL first.");
      return;
    }

    setScraping(true);
    try {
      const res = await fetch("/api/jobs/manual/scrape", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: rawUrl }),
      });

      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data?.error || "Failed to extract details from URL.");
        return;
      }

      if (!data?.ok) {
        setScrapeWarning(
          data?.message ||
            "This site blocks automated scraping. Please paste the job description below or fill in the fields manually.",
        );
        return;
      }

      const scraped = data.data as {
        title?: string;
        company?: string;
        location?: string[];
        fullDescription?: string;
      };
      const nextValues: Partial<ManualJobFormValues> = {};
      if (scraped.title) nextValues.title = scraped.title;
      if (scraped.company) nextValues.company = scraped.company;
      if (Array.isArray(scraped.location) && scraped.location.length > 0) {
        nextValues.location = scraped.location;
      }
      if (scraped.fullDescription) {
        nextValues.fullDescription = scraped.fullDescription;
      }
      form.setFieldsValue(nextValues);
    } catch {
      setScrapeWarning(
        "Could not reach the job posting URL. Please paste the job description below or fill in the fields manually.",
      );
    } finally {
      setScraping(false);
    }
  };

  const handleAnalyzeWithAI = async () => {
    setErrorMessage(null);
    const fullDescription =
      (form.getFieldValue("fullDescription") as string | undefined)?.trim() ??
      "";
    if (fullDescription.length < 20) {
      setErrorMessage(
        "Please paste a job description (at least 20 characters) before analyzing with AI.",
      );
      return;
    }

    setExtracting(true);
    try {
      const res = await fetch("/api/jobs/manual/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullDescription,
          title:
            (form.getFieldValue("title") as string | undefined)?.trim() || null,
          company:
            (form.getFieldValue("company") as string | undefined)?.trim() ||
            null,
        }),
      });

      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMessage(
          data?.error ||
            "AI service temporarily unavailable. Please try again later.",
        );
        return;
      }

      const extracted = data as {
        jobFacts?: JobFacts;
        suggestedTitle?: string | null;
        suggestedCompany?: string | null;
      };

      const nextValues: Partial<ManualJobFormValues> = {};
      const currentTitle = (
        form.getFieldValue("title") as string | undefined
      )?.trim();
      const currentCompany = (
        form.getFieldValue("company") as string | undefined
      )?.trim();
      const currentLocation = form.getFieldValue("location") as
        | string[]
        | undefined;

      if (!currentTitle && extracted.suggestedTitle) {
        nextValues.title = extracted.suggestedTitle;
      }
      if (!currentCompany && extracted.suggestedCompany) {
        nextValues.company = extracted.suggestedCompany;
      }

      if (extracted.jobFacts) {
        const facts = extracted.jobFacts;
        nextValues.mustHave = facts.mustHave ?? [];
        nextValues.niceToHave = facts.niceToHave ?? [];
        nextValues.softSkills = facts.softSkills ?? [];
        nextValues.seniority = facts.seniority ?? undefined;
        nextValues.yearsExperienceMin = facts.yearsExperienceMin ?? null;
        nextValues.employmentType = facts.employmentType ?? undefined;
        nextValues.workMode = facts.workMode ?? undefined;
        nextValues.isWorldwide = Boolean(facts.isWorldwide);
        nextValues.requiresUsWorkAuth = Boolean(facts.requiresUsWorkAuth);
        nextValues.providesRelocationVisa = Boolean(
          facts.providesRelocationVisa,
        );
        nextValues.salaryMin = facts.salaryMin ?? null;
        nextValues.salaryMax = facts.salaryMax ?? null;
        nextValues.currency = facts.currency ?? undefined;
        nextValues.salaryPeriod = facts.salaryPeriod ?? undefined;
        if (
          (!currentLocation || currentLocation.length === 0) &&
          facts.location
        ) {
          nextValues.location = [facts.location];
        }
      }

      form.setFieldsValue(nextValues);
    } catch {
      setErrorMessage(
        "Network error while analyzing job description. You can still fill in the fields manually and save.",
      );
    } finally {
      setExtracting(false);
    }
  };

  const handleSave = async () => {
    setErrorMessage(null);
    let values: ManualJobFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }

    setSaving(true);
    try {
      const endpoint = activeJobId
        ? `/api/jobs/manual/${encodeURIComponent(activeJobId)}`
        : "/api/jobs/manual";
      const method = activeJobId ? "PATCH" : "POST";

      const payload = {
        title: values.title.trim(),
        company: values.company.trim(),
        url: values.url?.trim() || null,
        location: values.location ?? [],
        fullDescription: values.fullDescription?.trim() || null,
        jobFacts: buildJobFactsFromValues(values),
      };

      const res = await fetch(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data?.error || "Failed to save manual job");
        return;
      }

      const saved = data as ManualJobSaveResponse;
      if (!jobId) {
        setCreatedJobId(saved.jobId);
      }
      setSaveResult(saved);
      onSaved(saved);
    } catch {
      setErrorMessage(
        "Network error while saving manual job. Please try again.",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={handleClose}
      placement="right"
      width={640}
      destroyOnHidden
      title={activeJobId ? "Edit Manual Job" : "Add Manual Job"}
      footer={
        <div className="flex items-center justify-between gap-3">
          <div>
            {saveResult && (
              <MatchBadge
                score={saveResult.matchScore}
                disqualified={saveResult.disqualified}
                disqualifyReason={saveResult.disqualifyReason}
              />
            )}
          </div>
          <Space>
            <Button onClick={handleClose}>Done</Button>
            <Button
              type="primary"
              loading={saving}
              disabled={loadingJob || scraping || extracting}
              onClick={handleSave}
            >
              Save
            </Button>
          </Space>
        </div>
      }
    >
      <Spin spinning={loadingJob}>
        <div className="space-y-4">
          {errorMessage && (
            <Alert
              type="error"
              title={errorMessage}
              showIcon
              closable
              onClose={() => setErrorMessage(null)}
            />
          )}

          {scrapeWarning && (
            <Alert
              type="warning"
              title={scrapeWarning}
              showIcon
              closable
              onClose={() => setScrapeWarning(null)}
            />
          )}

          {saveResult && (
            <Alert
              type="success"
              showIcon
              title="Job saved to Application Tracker"
            />
          )}

          <Form<ManualJobFormValues>
            form={form}
            layout="vertical"
            initialValues={{
              location: [],
              mustHave: [],
              niceToHave: [],
              softSkills: [],
              isWorldwide: false,
              requiresUsWorkAuth: false,
              providesRelocationVisa: false,
            }}
          >
            <div className="flex items-start gap-2">
              <Form.Item
                name="url"
                label="Job Posting URL (optional)"
                className="flex-1"
                rules={[
                  {
                    validator: async (_, value: string | undefined) => {
                      const trimmed = value?.trim();
                      if (!trimmed) return;
                      if (!/^https?:\/\//i.test(trimmed)) {
                        throw new Error("URL must use http:// or https://");
                      }
                      try {
                        new URL(trimmed);
                      } catch {
                        throw new Error("Please enter a valid URL");
                      }
                    },
                  },
                ]}
              >
                <Input placeholder="https://company.com/careers/job-123" />
              </Form.Item>
              <Form.Item label=" ">
                <Button
                  onClick={handleScrapeUrl}
                  loading={scraping}
                  disabled={saving || extracting}
                >
                  Extract from URL
                </Button>
              </Form.Item>
            </div>

            <Row gutter={12}>
              <Col span={12}>
                <Form.Item
                  name="title"
                  label="Job Title"
                  rules={[
                    {
                      required: true,
                      whitespace: true,
                      message: "Job title is required",
                    },
                  ]}
                >
                  <Input placeholder="Senior Backend Engineer" />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item
                  name="company"
                  label="Company"
                  rules={[
                    {
                      required: true,
                      whitespace: true,
                      message: "Company is required",
                    },
                  ]}
                >
                  <Input placeholder="Acme Corp" />
                </Form.Item>
              </Col>
            </Row>

            <Form.Item name="location" label="Location">
              <Select
                mode="tags"
                tokenSeparators={[","]}
                placeholder="Remote, New York, Berlin..."
              />
            </Form.Item>

            <Form.Item name="fullDescription" label="Full Job Description">
              <Input.TextArea
                rows={5}
                placeholder="Paste the job description here..."
              />
            </Form.Item>

            <div className="mb-4 flex justify-end">
              <Button
                onClick={handleAnalyzeWithAI}
                loading={extracting}
                disabled={saving || scraping}
              >
                Analyze with AI
              </Button>
            </div>

            <Form.Item name="mustHave" label="Must-Have Skills">
              <Select
                mode="tags"
                tokenSeparators={[","]}
                placeholder="TypeScript, PostgreSQL, React..."
              />
            </Form.Item>

            <Row gutter={12}>
              <Col span={12}>
                <Form.Item name="niceToHave" label="Nice-to-Have Skills">
                  <Select
                    mode="tags"
                    tokenSeparators={[","]}
                    placeholder="Docker, GraphQL..."
                  />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item name="softSkills" label="Soft Skills">
                  <Select
                    mode="tags"
                    tokenSeparators={[","]}
                    placeholder="Leadership, Communication..."
                  />
                </Form.Item>
              </Col>
            </Row>

            <Row gutter={12}>
              <Col span={8}>
                <Form.Item name="seniority" label="Seniority">
                  <Select
                    allowClear
                    placeholder="Select..."
                    options={[
                      { label: "Junior", value: "junior" },
                      { label: "Mid", value: "mid" },
                      { label: "Senior", value: "senior" },
                      { label: "Lead", value: "lead" },
                      { label: "Principal", value: "principal" },
                    ]}
                  />
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item name="workMode" label="Work Mode">
                  <Select
                    allowClear
                    placeholder="Select..."
                    options={[
                      { label: "Remote", value: "remote" },
                      { label: "Hybrid", value: "hybrid" },
                      { label: "Onsite", value: "onsite" },
                    ]}
                  />
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item name="employmentType" label="Employment Type">
                  <Select
                    allowClear
                    placeholder="Select..."
                    options={[
                      { label: "Permanent", value: "permanent" },
                      { label: "Contract", value: "contract" },
                      { label: "Freelance", value: "freelance" },
                    ]}
                  />
                </Form.Item>
              </Col>
            </Row>

            <Row gutter={12}>
              <Col span={6}>
                <Form.Item name="yearsExperienceMin" label="Min Years Exp">
                  <InputNumber
                    min={0}
                    max={50}
                    precision={0}
                    className="w-full"
                  />
                </Form.Item>
              </Col>
              <Col span={6}>
                <Form.Item name="salaryMin" label="Salary Min">
                  <InputNumber min={0} max={10000000} className="w-full" />
                </Form.Item>
              </Col>
              <Col span={6}>
                <Form.Item name="salaryMax" label="Salary Max">
                  <InputNumber min={0} max={10000000} className="w-full" />
                </Form.Item>
              </Col>
              <Col span={6}>
                <Form.Item name="currency" label="Currency">
                  <Input maxLength={3} placeholder="USD" />
                </Form.Item>
              </Col>
            </Row>

            <Row gutter={12}>
              <Col span={8}>
                <Form.Item name="salaryPeriod" label="Salary Period">
                  <Select
                    allowClear
                    placeholder="Select..."
                    options={[
                      { label: "Yearly", value: "YEARLY" },
                      { label: "Monthly", value: "MONTHLY" },
                      { label: "Hourly", value: "HOURLY" },
                    ]}
                  />
                </Form.Item>
              </Col>
              <Col span={5}>
                <Form.Item
                  name="isWorldwide"
                  label="Worldwide"
                  valuePropName="checked"
                >
                  <Switch />
                </Form.Item>
              </Col>
              <Col span={6}>
                <Form.Item
                  name="requiresUsWorkAuth"
                  label="US Auth Req."
                  valuePropName="checked"
                >
                  <Switch />
                </Form.Item>
              </Col>
              <Col span={5}>
                <Form.Item
                  name="providesRelocationVisa"
                  label="Visa/Reloc."
                  valuePropName="checked"
                >
                  <Switch />
                </Form.Item>
              </Col>
            </Row>
          </Form>
        </div>
      </Spin>
    </Drawer>
  );
}
