"""Shared settings for the single-user intraday workbench."""
from typing import Literal

from pydantic import AwareDatetime, BaseModel, Field, FiniteFloat, model_validator


class FinancingInput(BaseModel):
    debt: FiniteFloat = Field(ge=0)
    ratio: FiniteFloat = Field(ge=0)
    net_other: FiniteFloat = Field(alias="netOther")
    target: FiniteFloat = Field(ge=0)
    at: AwareDatetime


class PriceEvent(BaseModel):
    at: AwareDatetime
    source: str = Field(min_length=1, max_length=64)
    value: FiniteFloat
    price: FiniteFloat = Field(gt=0)


class PriceRule(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    symbol: str = Field(pattern=r"^[0-9]{6}$")
    direction: Literal["above", "below"]
    metric: Literal["price", "change"]
    threshold: FiniteFloat
    active: bool = False
    event: PriceEvent | None = None

    @model_validator(mode="after")
    def validate_price_threshold(self):
        if self.metric == "price" and self.threshold <= 0:
            raise ValueError("Price thresholds must be positive")
        return self


class IntradaySettings(BaseModel):
    revision: int = Field(default=0, ge=0, lt=2**53 - 1)
    rules: list[PriceRule] = Field(default_factory=list, max_length=200)
    accounts: dict[int, FinancingInput] = Field(default_factory=dict, max_length=100)
