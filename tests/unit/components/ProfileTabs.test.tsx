/**
 * @jest-environment jsdom
 */
import "@testing-library/jest-dom";
import React from "react";
import { render, screen } from "@testing-library/react";
import ProfileTabs from "@/components/profile/ProfileTabs";

let mockTabParam: string | null = null;

jest.mock("next/navigation", () => ({
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    prefetch: jest.fn(),
    back: jest.fn(),
    forward: jest.fn(),
    refresh: jest.fn(),
  }),
  useSearchParams: () => {
    const params = new URLSearchParams();
    if (mockTabParam !== null) {
      params.set("tab", mockTabParam);
    }
    return params;
  },
  usePathname: () => "/profile",
}));

jest.mock("@/contexts/ProfileContext", () => ({
  useProfileContext: () => ({
    profile: {
      id: "profile-1",
      basicData: {
        firstName: "Jane",
        lastName: "Doe",
        email: "jane@example.com",
        phone: null,
        location: null,
        linkedin: null,
        github: null,
        website: null,
        title: null,
        summary: null,
      },
      experiences: [],
      education: [],
      projects: [],
      skills: [],
      references: [],
      summaries: [],
      cvs: [],
      embeddingSyncedAt: null,
    },
    loading: false,
    saveStatus: "idle",
    updateBasicDataState: jest.fn(),
    addExperience: jest.fn(),
    updateExperienceState: jest.fn(),
    deleteExperience: jest.fn(),
    addEducation: jest.fn(),
    updateEducationState: jest.fn(),
    deleteEducation: jest.fn(),
    addProject: jest.fn(),
    updateProjectState: jest.fn(),
    deleteProject: jest.fn(),
    updateSkillsState: jest.fn(),
    updateReferencesState: jest.fn(),
    syncProfile: jest.fn(),
    isSyncOutOfDate: false,
  }),
}));

jest.mock("@/components/profile/BasicDataForm", () => {
  const MockBasic = () => <div data-testid="basic-form">Basic Data Form</div>;
  return MockBasic;
});
jest.mock("@/components/profile/ExperienceForm", () => {
  const MockExp = () => <div>Experience Form</div>;
  return MockExp;
});
jest.mock("@/components/profile/EducationForm", () => {
  const MockEdu = () => <div>Education Form</div>;
  return MockEdu;
});
jest.mock("@/components/profile/ProjectForm", () => {
  const MockProj = () => <div>Project Form</div>;
  return MockProj;
});
jest.mock("@/components/profile/SkillsForm", () => {
  const MockSkills = () => <div>Skills Form</div>;
  return MockSkills;
});
jest.mock("@/components/profile/ReferencesForm", () => {
  const MockRefs = () => <div>References Form</div>;
  return MockRefs;
});
jest.mock("@/components/profile/PreferencesForm", () => {
  const MockPrefs = () => (
    <div data-testid="preferences-form">Preferences Form</div>
  );
  return MockPrefs;
});

describe("ProfileTabs — ?tab= deep-linking (APC-54)", () => {
  beforeEach(() => {
    mockTabParam = null;
  });

  it("activates the Preferences tab when ?tab=preferences is present", () => {
    mockTabParam = "preferences";
    render(<ProfileTabs />);

    const prefsTab = screen.getByRole("tab", { name: "Preferences" });
    expect(prefsTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("preferences-form")).toBeInTheDocument();
  });

  it("defaults to Basic Data when ?tab= is absent", () => {
    mockTabParam = null;
    render(<ProfileTabs />);

    const basicTab = screen.getByRole("tab", { name: "Basic Data" });
    expect(basicTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("basic-form")).toBeInTheDocument();
  });

  it("falls back to Basic Data when ?tab= has an unknown value", () => {
    mockTabParam = "nonexistent-tab";
    render(<ProfileTabs />);

    const basicTab = screen.getByRole("tab", { name: "Basic Data" });
    expect(basicTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("basic-form")).toBeInTheDocument();
  });
});
