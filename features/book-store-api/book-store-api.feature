@api
Feature: Book Store API

  @API-01 @positive
  Scenario: List every book in the store
    When the user asks for the list of books
    Then the list has every book from the test data

  @API-02 @positive
  Scenario: Create a user
    When a new user is created
    Then the new user has an id and no books

  @API-03 @positive
  Scenario: Get a token and become authorized
    Given a new user without a token
    And the user is not authorized yet
    When the user gets a token
    Then the user is authorized

  @API-04 @positive
  Scenario: Add a book to the collection
    Given a new user with a token
    When the user adds a book
    Then the collection has only that book

  @API-05 @positive
  Scenario: Remove one book from the collection
    Given a new user with a token
    And the user adds two books
    When the user removes the first book
    Then the collection has only the second book

  @API-06 @positive
  Scenario: Delete a user
    Given a new user with a token
    When the user is deleted
    Then the user can no longer get a token

  @API-07 @negative
  Scenario: A weak password is rejected
    When a user is created with a weak password
    Then the API rejects the request because of "weak password"

  @API-08 @negative
  Scenario: Creating the same user twice is rejected
    Given a new user without a token
    When that user is created again
    Then the API rejects the request because of "existing user"

  @API-09 @negative
  Scenario: A wrong password gets no token
    Given a new user without a token
    When the user asks for a token with a wrong password
    Then the API gives no token

  @API-10 @negative
  Scenario: Adding a book without a token is rejected
    Given a new user with a token
    When the user adds a book without the token
    Then the API rejects the request because of "missing token"
    And the collection is empty

  @API-11 @negative
  Scenario: Adding an unknown ISBN is rejected
    Given a new user with a token
    When the user adds a book with an unknown ISBN
    Then the API rejects the request because of "unknown ISBN"
    And the collection is empty

  @API-12 @negative
  Scenario: Adding the same book twice is rejected
    Given a new user with a token
    And the user adds a book
    When the user adds that book again
    Then the API rejects the request because of "book already added"
    And the collection has only that book
