// Fixtures for scripts/mcp-apps-browser.mjs: tool answers from the MCP smoke
// fixtures (made-up games and prices), trimmed to what the cards read.
export const POSITION = {
 "tool": "evaluate_position",
 "access": "owner",
 "as_of": "2026-11-02T14:00:00Z",
 "warnings": [
  "PARTIAL_SIGNALS: could not read picks-loop-state.json, picks-loop.json, valuation-lab.json, calendar.json, rfr-history.json."
 ],
 "results": {
  "position": {
   "symbol": "NVDA",
   "kind": "call",
   "strike": 210,
   "expiry": "2026-11-20",
   "days_to_expiry": 18,
   "contracts": 2,
   "cost_per_contract": 300,
   "cost_basis_usd": 600,
   "cost_per_share": 3,
   "opened": null,
   "days_held": null,
   "spot": 201,
   "spot_from": "live Yahoo (REGULAR)",
   "option": {
    "bid": 3.9,
    "ask": 4.1,
    "mid": 4,
    "last": 4,
    "mark_from": "mid",
    "quote_from": "live Yahoo",
    "quote_as_of": "2026-11-02T15:00:00.000Z",
    "spread_pct_of_mid": 5,
    "open_interest": 900,
    "volume": 40,
    "iv_pct": 41,
    "quote_iv_pct": 45
   },
   "intrinsic": 0,
   "time_value": 4,
   "moneyness_pct": -4.3,
   "value_mid_usd": 800,
   "value_if_sold_at_bid_usd": 780,
   "pnl_mid_usd": 200,
   "pnl_mid_pct": 33.3,
   "pnl_if_sold_usd": 180,
   "pnl_if_sold_pct": 30
  },
  "odds": {
   "breakeven_at_expiry_on_your_cost": 213,
   "move_needed_pct": 6,
   "breakeven_for_a_fresh_buyer": 214,
   "fresh_move_needed_pct": 6.5,
   "chance_in_the_money_at_expiry_pct": 30.9,
   "chance_past_your_breakeven_at_expiry_pct": 25.7,
   "chance_past_fresh_breakeven_at_expiry_pct": 24,
   "chance_touch_your_breakeven_before_expiry_pct": 51.4,
   "one_sigma_range_at_expiry": [
    183.39,
    220.3
   ],
   "one_sigma_move_pct": 9.2
  },
  "scenarios": {
   "stock_prices": [
    195,
    201,
    215
   ],
   "rows": [
    {
     "date": "2026-11-02",
     "days_to_expiry": 18,
     "option": [
      2.29,
      4,
      10.8
     ],
     "pnl_usd": [
      -142,
      200,
      1561
     ],
     "pnl_pct": [
      -24,
      33,
      260
     ]
    },
    {
     "date": "2026-11-10",
     "days_to_expiry": 10,
     "option": [
      0.99,
      2.25,
      8.76
     ],
     "pnl_usd": [
      -402,
      -150,
      1152
     ],
     "pnl_pct": [
      -67,
      -25,
      192
     ]
    },
    {
     "date": "2026-11-20",
     "days_to_expiry": 0,
     "option": [
      0,
      0,
      5
     ],
     "pnl_usd": [
      -600,
      -600,
      400
     ],
     "pnl_pct": [
      -100,
      -100,
      67
     ]
    }
   ],
   "note": "Option value per share and position P/L on your cost at each stock price and date (close of that day; 41% IV held flat; the last row is expiry, intrinsic value only)."
  },
  "exit_plan": {
   "profit_target": {
    "option_price": 4.5,
    "gain_pct": 50,
    "position_value_usd": 900,
    "stock_price_today": 202.4,
    "stock_price_on_time_stop": 202.54,
    "reached": false,
    "then": "Take half at the target and trail the rest 25 points under its best value, or close it all."
   },
   "stop": {
    "option_price": 1.5,
    "loss_pct": -50,
    "position_value_usd": 300,
    "stock_price_today": 191,
    "stock_price_on_time_stop": 191.19,
    "hit": false,
    "chart_level": null,
    "chart_note": "A close under the 20-day low (n/a) breaks the bullish case."
   },
   "time_stop": {
    "date": "2026-11-02",
    "why": "21 days before expiry, when time decay speeds up",
    "reached": true,
    "days_left_after": 18,
    "rule": "If neither the target nor the stop has hit by this date, close or roll: the last weeks cost the most decay."
   },
   "rules_used": {
    "target_pct": 50,
    "stop_pct": -50,
    "time_stop_days": 21
   },
   "note": "Rules of thumb, not fitted to this stock; change them with target_pct, stop_pct and time_stop_days. Stock levels assume IV stays where it is."
  },
  "verdict": {
   "verdict": "trim",
   "score": 1,
   "rule": "Sum of the points below: +2 or more hold, -2 or less exit, in between trim. The stop adds -2, the time-stop window -1. Fixed rules, not advice.",
   "reasons_for": [
    "Mingstreet grade (+2): Grade +8.0 (strong): agrees with your position.",
    "Top Picks (+1): On Top Picks as a call (actionable)."
   ],
   "reasons_against": [
    "Time decay (-1): Loses about 4.84% of its value a day ($39.00 for the position): fast.",
    "Time stop (-1): Inside the time-stop window: time decay is fastest now."
   ],
   "neutral": [
    "Strategy engines: No engine holds or wants this stock today.",
    "Market odds: 25.7% market odds of finishing past your breakeven $213.00 (needs +6.0%).",
    "Hold vs sell now: Holding with the plan is worth +0.3% (+$2.00) against selling at the bid now, under no edge (Mingstreet's forecast has not shown skill yet)."
   ],
   "notes": []
  }
 }
};

export const GAME_DAY = {
 "tool": "sports_game_day",
 "access": "owner",
 "as_of": "2026-11-02T18:00:00.000Z",
 "warnings": [
  "NOT_A_PRICE: a chance is not a bet by itself; compare it with the price's breakeven (-110 needs 52.4%, -300 needs 75%). Lines move and players are scratched up to game time."
 ],
 "results": {
  "sport": "nfl",
  "day": "2026-11-05",
  "total_games": 1,
  "next_offset": null,
  "report": [
   {
    "game_id": "2026_09_den_kc",
    "matchup": "DEN @ KC",
    "start_et": "Thu 8:15 PM ET",
    "odds": {
     "source": "nflverse schedule (consensus line)",
     "moneyline": {
      "kc": {
       "american": "+130",
       "books_no_vig": 0.4174,
       "books_fair": "+140",
       "model": null
      },
      "den": {
       "american": "-150",
       "books_no_vig": 0.5826,
       "books_fair": "-140",
       "model": null
      },
      "check": null
     },
     "spread": {
      "line": "KC -3.5",
      "home_line": -3.5,
      "books_home_cover": 0.5,
      "model_home_cover": null,
      "check": null
     },
     "total": {
      "line": 44.5,
      "books_over": 0.5,
      "model_over": null,
      "check": null
     },
     "model_expected": null,
     "lean": null,
     "model_status": "not_enough_games"
    },
    "availability": {
     "den": {
      "out": [],
      "questionable": []
     },
     "kc": {
      "out": [],
      "questionable": [
       {
        "name": "Patrick Mahomes",
        "status": "Questionable",
        "position": "QB",
        "detail": "Ankle",
        "source": "NFL official report"
       }
      ]
     }
    },
    "weather": {
     "where": "outdoors",
     "temp_f": 28,
     "feels_f": 18,
     "wind_mph": 17,
     "gust_mph": 30,
     "precip_chance": 70,
     "precip_in": 0.2,
     "snow_in": 1.2,
     "condition": "snow"
    },
    "reasons": {
     "odds": [
      "DEN favored: books 58.3% to win (-150).",
      "Spread KC -3.5: books 50% for KC to cover.",
      "Total 44.5: books 50% over.",
      "No lean: the team model has no forecast for this game, so these are the books' prices only, not a pick.",
      "Breakeven: a -110 bet needs 52.4% to win; -150 needs 60%, +150 needs 40%."
     ],
     "availability": [
      "KC questionable: Patrick Mahomes."
     ],
     "teams": [
      "DEN 0-1, 0-1 in the last 1, average margin -4. 0-1 against the spread, overs 1-0.",
      "KC 1-0, 1-0 in the last 1, average margin +4. 1-0 against the spread, overs 1-0.",
      "Rest: DEN 7 days since their last game, KC 7."
     ],
     "weather": [
      "Kickoff forecast: 28°F (feels 18°F), wind up to 17 mph, gusts 30, 70% chance of rain or snow, snow; about 1.2 in of snow.",
      "Snow: 42 outdoor games with snow at kickoff since 2010 finished 4 points over the closing total on average (give or take 2.1): no reliable lean on the total. Both teams together ran for about 38 more yards and threw for about 55 fewer than their season averages; field goals 80% against 84% in dry games.",
      "Since 2010, 274 outdoor games with 15 to 20 mph wind finished 1.56 points under the closing total on average (under 55.6% of the time); the books mostly price weather in already, so treat it as a lean on the under, not a lock.",
      "Since 2010, 194 outdoor games with temperatures below 32°F finished 0.65 points over the closing total on average (under 48.2% of the time); that is within normal noise, so the weather is no real edge on the total.",
      "Player stats: weather was tested as a model input for NFL player stats and did not help, so the player numbers here ignore it."
     ],
     "line_moves": [
      "No line history stored for this game yet."
     ]
    }
   }
  ]
 }
};

// A shares answer from evaluatePosition (the position-eval smoke's made-up GOOGL chain).
export const SHARES = {
 "tool": "evaluate_position",
 "access": "owner",
 "as_of": "2026-11-02T14:00:00Z",
 "warnings": [],
 "results": {
  "position": {
   "symbol": "GOOGL",
   "kind": "shares",
   "shares": 200,
   "cost_per_share": 280.25,
   "cost_basis_usd": 56050,
   "opened": null,
   "days_held": null,
   "spot": 299.98,
   "spot_from": "test",
   "value_usd": 59995,
   "pnl_usd": 3945,
   "pnl_pct": 7
  },
  "odds": {
   "chance_above_your_cost_in_30d_pct": 74.5,
   "chance_above_your_cost_in_90d_pct": 64,
   "one_sigma_range_30d": [
    271.23,
    331.77
   ],
   "basis": "Lognormal at the stock's ATM IV, no edge."
  },
  "scenarios": {
   "stock_prices": [
    254.98,
    269.98,
    284.98,
    299.98,
    314.97,
    329.97,
    344.97
   ],
   "pnl_usd": [
    -5054,
    -2054,
    945,
    3945,
    6945,
    9945,
    12944
   ]
  },
  "exit_plan": {
   "profit_target": {
    "stock_price": 304.97,
    "gain_from_here_pct": 1.7,
    "from": "20-day high"
   },
   "stop": {
    "stock_price": 262.73,
    "loss_from_here_pct": -12.4,
    "position_pnl_at_stop_usd": -3504,
    "from": "20/50-day low"
   },
   "time_stop": {
    "date": "2027-02-03",
    "rule": "Review before the next earnings print: hold through it only on purpose."
   },
   "note": "Rules of thumb from chart levels and the Valuation lab; change them as you like."
  },
  "verdict": {
   "verdict": "trim",
   "score": -1,
   "rule": "Sum of the points below: +2 or more hold, -2 or less exit, in between trim. The stop adds -2, the time-stop window -1. Fixed rules, not advice.",
   "reasons_for": [
    "Valuation lab (+1): Modeled value $360.00 is +20.0% vs the price (looks cheap). A multi-year read; weak over weeks."
   ],
   "reasons_against": [
    "Price trend (-1): Price $299.98 is below its 50-day ($314.61) and 200-day ($336.04) averages: the trend points down.",
    "Market tape (-1): Market reads risk-off: a headwind for a bet on the stock going up."
   ],
   "neutral": [
    "Mingstreet grade: Grade +2.6: no trade either way (the bar is 4).",
    "Top Picks: Not on today's Top Picks.",
    "Strategy engines: No engine holds or wants this stock today.",
    "Company credit: Credit fine (AA+, spread 56.5 bp).",
    "Mingstreet forecast: Loop gives 32% odds the stock is higher in 10 sessions (expected -3.7%); not counted: it has not beaten a coin flip yet."
   ],
   "notes": []
  }
 }
};
