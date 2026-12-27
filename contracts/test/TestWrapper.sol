// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {ERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {ERC20, IERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Tests only: stands in for the token under cUSDCMock, with minting open to anyone.
contract TestUnderlying is ERC20 {
    constructor() ERC20("Test USDC", "tUSDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice Tests only: stands in for cUSDCMock, a confidential wrapper of `TestUnderlying`.
contract TestWrapper is ERC7984ERC20Wrapper, ZamaMultiChainConfig {
    constructor(IERC20 underlying_) ERC7984("Test Confidential USDC", "tcUSDC", "") ERC7984ERC20Wrapper(underlying_) {}
}
