package models

import (
	"maps"
	"slices"
	"testing"

	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
)

// Version 1 of the AWS SDK stored a message under the json names. Version 2
// (October 2025) reads dynamodbav names only, so a message went out as "Name"
// and "Email", and a table whose key is one of the old names refuses that.
func TestContactMessagesKeepTheirStoredNames(t *testing.T) {
	item, err := attributevalue.MarshalMap(ContactForm{Name: "Jane", Email: "jane@example.com", Message: "Hi", RobotCheck: 1, RobotNum: 8})
	if err != nil {
		t.Fatal(err)
	}
	got, want := slices.Sorted(maps.Keys(item)), []string{"email", "message", "name", "number", "robot", "website"}
	if !slices.Equal(got, want) {
		t.Errorf("stored under %v, want %v", got, want)
	}
}
