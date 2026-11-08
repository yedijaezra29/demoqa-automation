@webtables
Feature: Web Tables

  Background:
    Given the user opens the Web Tables page

  @WEBTABLES-01 @positive
  Scenario: Add several users at once
    When the user adds every user from the test data
    Then every one of those users shows in the table

  @WEBTABLES-02 @positive
  Scenario: Search for a user that was added
    Given the user adds every user from the test data
    When the user searches for one of those users
    Then the table shows only the user searched for

  @WEBTABLES-03 @positive
  Scenario: Delete a user from the table
    When the user deletes one user
    Then that user is gone from the table

  @WEBTABLES-04 @negative
  Scenario: Search for a user that is not in the table
    When the user searches for a name that is not in the table
    Then the table shows no users

  @negative
  Scenario Outline: Add form rejects <case>
    When the user fills in the Add form with "<case>"
    And the user clicks Submit on the Add form
    Then the Add form rejects that input

    @WEBTABLES-05
    Examples:
      | case            |
      | email without @ |

    @WEBTABLES-06
    Examples:
      | case             |
      | empty First Name |

    @WEBTABLES-07
    Examples:
      | case             |
      | Age with letters |

    @WEBTABLES-08
    Examples:
      | case                |
      | Salary with letters |

  @WEBTABLES-09 @negative
  Scenario: Add form rejects an empty submission
    When the user clicks Submit on the Add form without filling anything in
    Then the Add form rejects every empty field
