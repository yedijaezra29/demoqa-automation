@practice-form
Feature: Student Registration Form

  Background:
    Given the user opens the Student Registration Form page

  @FORM-01 @positive
  Scenario: Fill in every field and submit
    When the user fills in every field with the student data
    And the user clicks Submit
    Then the confirmation popup shows all the student data

  @FORM-02 @positive
  Scenario: Required fields alone are enough to submit
    When the user fills in only the required fields
    And the user clicks Submit
    Then the confirmation popup shows only the required field data

  @FORM-03 @positive
  Scenario: A Mobile over 10 digits keeps the first 10
    When the user types more than 10 digits into Mobile
    Then the Mobile field keeps only the first 10 digits
    When the user clicks Submit
    Then the confirmation popup shows those 10 Mobile digits

  @negative
  Scenario Outline: Form rejects <case>
    When the user fills in the required fields but with "<case>"
    And the user clicks Submit
    Then the form rejects that input

    @FORM-04
    Examples:
      | case             |
      | empty First Name |

    @FORM-05
    Examples:
      | case            |
      | empty Last Name |

    @FORM-06
    Examples:
      | case                   |
      | Mobile under 10 digits |

    @FORM-07
    Examples:
      | case                |
      | Mobile with letters |

    @FORM-08
    Examples:
      | case            |
      | email without @ |

    @FORM-09
    Examples:
      | case               |
      | no Gender selected |

  @FORM-10 @negative
  Scenario: Form rejects an empty submission
    When the user clicks Submit
    Then the form rejects every empty required field
