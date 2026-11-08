@droppable
Feature: Droppable

  @DROPPABLE-01 @positive
  Scenario: Drag the Drag Me box onto the drop target
    Given the user opens the "Simple" tab on the Droppable page
    When the user drags the "Drag Me" box onto the drop target
    Then the drop target accepts the box

  @DROPPABLE-02 @positive
  Scenario: The Accept tab target accepts the Acceptable box
    Given the user opens the "Accept" tab on the Droppable page
    When the user drags the "Acceptable" box onto the drop target
    Then the drop target accepts the box

  @DROPPABLE-03 @negative
  Scenario: Drop the box outside the drop target
    Given the user opens the "Simple" tab on the Droppable page
    When the user drags the "Drag Me" box and drops it outside the drop target
    Then the drop target stays empty

  @DROPPABLE-04 @negative
  Scenario: The Accept tab target rejects the Not Acceptable box
    Given the user opens the "Accept" tab on the Droppable page
    When the user drags the "Not Acceptable" box onto the drop target
    Then the drop target stays empty
