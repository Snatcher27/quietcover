import { parseAbi } from 'viem';

/** What the site uses of cUSDCMock, the private token, and of the ordinary token beneath it. */
export const tokenAbi = parseAbi([
  'function mint(address to, uint256 amount)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function balanceOf(address owner) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function wrap(address to, uint256 amount) returns (bytes32)',
  'function confidentialBalanceOf(address owner) view returns (bytes32)',
  'function setOperator(address operator, uint48 until)',
  'function isOperator(address holder, address spender) view returns (bool)',
]);
