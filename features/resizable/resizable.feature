@resizable
Feature: Resizable

  Background:
    Given the user opens the Resizable page

  @positive
  Scenario Outline: Resize the box to <size> pixels
    When the user drags the box corner to "<size>" pixels
    Then the box has the expected size

    @RESIZABLE-01
    Examples: Requested size
      | size      |
      | 400 x 200 |

    @RESIZABLE-02
    Examples: Minimum size
      | size      |
      | 150 x 150 |

    @RESIZABLE-03
    Examples: Maximum size
      | size      |
      | 500 x 300 |

  @negative
  Scenario Outline: The box stops at its limit when dragged to <size> pixels
    When the user drags the box corner to "<size>" pixels
    Then the box size stops at the allowed limit

    @RESIZABLE-04
    Examples: Past the maximum size
      | size      |
      | 600 x 400 |

    @RESIZABLE-05
    Examples: Below the minimum size
      | size      |
      | 100 x 100 |
