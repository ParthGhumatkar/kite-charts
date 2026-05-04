import { NextRequest, NextResponse } from 'next/server'
import { generateSession, saveSession } from '@/lib/kite'

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const requestToken = searchParams.get('request_token')
  const status = searchParams.get('status')

  if (status !== 'success' || !requestToken) {
    return NextResponse.redirect(new URL('/?auth=failed', request.url))
  }

  try {
    const accessToken = await generateSession(requestToken)
    saveSession(accessToken)
    return NextResponse.redirect(new URL('/?auth=success', request.url))
  } catch (err) {
    console.error('Session generation failed:', err)
    return NextResponse.redirect(new URL('/?auth=failed', request.url))
  }
}