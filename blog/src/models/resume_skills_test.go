package models

import (
	"reflect"
	"strings"
	"testing"
)

func TestResumeSkillListKeepsParenthesesTogether(t *testing.T) {
	cases := map[string][]string{
		"AWS, Azure, Azure Government, GCP, Kubernetes (AKS, GKE), Docker":  {"AWS", "Azure", "Azure Government", "GCP", "Kubernetes (AKS, GKE)", "Docker"},
		"Kafka, Redis, PostgreSQL, DynamoDB, EMR (YARN, HBase, Presto), S3": {"Kafka", "Redis", "PostgreSQL", "DynamoDB", "EMR (YARN, HBase, Presto)", "S3"},
		"Golang, Python, Java": {"Golang", "Python", "Java"},
		"A (b, (c, d), e), F":  {"A (b, (c, d), e)", "F"},
		"A), B, C":             {"A)", "B", "C"},
		"A (b, c, D":           {"A (b, c, D"},
		" , A ,, B , ":         {"A", "B"},
		"":                     {},
	}
	for in, want := range cases {
		if got := (ResumeSkill{Items: in}).List(); !reflect.DeepEqual(got, want) {
			t.Errorf("List(%q) = %q, want %q", in, got, want)
		}
	}
}

// Every skill entry in the real resume.json must have balanced parentheses
// and every source item must survive the split unchanged.
func TestResumeSkillListOnRealResume(t *testing.T) {
	r, err := LoadResumeFrom("../../data/resume.json")
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range r.Skills {
		items := s.List()
		if got := strings.Join(items, ", "); got != strings.TrimSpace(s.Items) {
			t.Errorf("%s: rejoined %q != source %q", s.Category, got, s.Items)
		}
		for _, it := range items {
			if strings.Count(it, "(") != strings.Count(it, ")") {
				t.Errorf("%s: entry %q has unbalanced parentheses", s.Category, it)
			}
		}
	}
}
