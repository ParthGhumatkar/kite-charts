import { NextResponse } from 'next/server'
import { getLoginUrl } from '@/lib/kite'

export async function GET() {
  const loginUrl = getLoginUrl()
  return NextResponse.redirect(loginUrl)
}